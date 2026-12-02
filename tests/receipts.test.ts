import "./databases.ts";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { sql, closeDb } from "../src/db.ts";
import {
  BudgetExceededError,
  completeReceipt,
  paidRequest,
  ProviderRejectedError,
  providerStopKey,
  ReceiptBusyError,
  ReceiptUnknownError,
  type ReceiptRequest,
} from "../src/providers/receipts.ts";

const prefix = `receipts-test-${randomUUID()}`;
const services: string[] = [];

function request(label: string): ReceiptRequest {
  const service = `${prefix}-${label}`;
  services.push(service);
  return { service, purpose: "test", identity: { label } };
}

async function allow(service: string, perMinute = 10): Promise<void> {
  await sql`INSERT INTO budgets (service, per_minute, per_hour, per_day)
            VALUES (${service}, ${perMinute}, 100, 1000)`;
}

async function migrate(): Promise<void> {
  const dir = path.resolve(import.meta.dirname, "../migrations");
  const files = (await readdir(dir)).filter((file) => file.endsWith(".sql")).sort();
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('source-agent:test-migrations'))`;
    for (const file of files) await tx.unsafe(await readFile(path.join(dir, file), "utf8"));
  });
}

before(migrate);

after(async () => {
  // A failed schema assertion still closes the connection without masking that failure.
  const [schema] = await sql`SELECT to_regclass('receipts') AS receipts, to_regclass('budgets') AS budgets, to_regclass('settings') AS settings`;
  if (schema.receipts && services.length) await sql`DELETE FROM receipts WHERE service IN ${sql(services)}`;
  if (schema.budgets && services.length) await sql`DELETE FROM budgets WHERE service IN ${sql(services)}`;
  if (schema.settings) await sql`DELETE FROM settings WHERE key LIKE ${`provider.stop.${prefix}%`}`;
  await closeDb();
});

test("migrations create paid-provider storage and preserve configured budgets on rerun", async () => {
  for (const table of ["receipts", "receipt_attempts", "budgets", "settings"]) {
    const [row] = await sql`SELECT to_regclass(${table}) AS relation`;
    assert.equal(row.relation, table, `migration must create ${table}`);
  }
  const req = request("migration");
  await allow(req.service, 7);
  await migrate();
  const [budget] = await sql`SELECT per_minute FROM budgets WHERE service = ${req.service}`;
  assert.equal(budget.per_minute, 7);
});

test("an unconfigured budget denies the paid call without creating a receipt", async () => {
  const req = request("missing-budget");
  let calls = 0;
  await assert.rejects(paidRequest(req, async () => {
    calls++;
    return { response: "must not be sent" };
  }), (error: unknown) => error instanceof BudgetExceededError && /not configured/.test(error.message));
  assert.equal(calls, 0);
  const [count] = await sql`SELECT count(*) AS count FROM receipts WHERE service = ${req.service}`;
  assert.equal(count.count, 0);
});

test("a zero budget window denies the paid call", async () => {
  const req = request("zero-budget");
  await allow(req.service, 0);
  let calls = 0;
  await assert.rejects(paidRequest(req, async () => {
    calls++;
    return { response: null };
  }), BudgetExceededError);
  assert.equal(calls, 0);
});

test("a completed paid request reuses its saved response even after the budget is removed", async () => {
  const req = request("reuse");
  await allow(req.service);
  let calls = 0;
  const call = async () => {
    calls++;
    return { response: { text: "saved" }, requestId: "test-id", usage: { tokens: 12 }, cost: { amount: 0.03, currency: "CNY", basis: "actual" as const } };
  };
  const first = await paidRequest(req, call);
  assert.equal(first.reused, false);
  await sql.begin(async (tx) => { await completeReceipt(tx, first.receiptId); });
  await sql`DELETE FROM budgets WHERE service = ${req.service}`;
  const second = await paidRequest(req, call);
  assert.equal(second.receiptId, first.receiptId);
  assert.equal(second.reused, true);
  assert.deepEqual(second.response, { text: "saved" });
  assert.equal(calls, 1);
  const [receipt] = await sql`SELECT status, request_id, cost, currency, cost_basis FROM receipts WHERE id = ${first.receiptId}`;
  assert.deepEqual({ ...receipt }, { status: "completed", request_id: "test-id", cost: 0.03, currency: "CNY", cost_basis: "actual" });
  const [attempt] = await sql`SELECT status, origin, usage FROM receipt_attempts WHERE receipt_id = ${first.receiptId}`;
  assert.equal(attempt.status, "received");
  assert.equal(attempt.origin, "live");
  assert.deepEqual(attempt.usage, { tokens: 12 });
});

test("concurrent distinct requests cannot exceed one remaining service budget", async () => {
  const req = request("concurrent-budget");
  await allow(req.service, 1);
  let calls = 0;
  const call = async () => { calls++; return { response: "ok" }; };
  const outcomes = await Promise.allSettled([
    paidRequest({ ...req, identity: "first" }, call),
    paidRequest({ ...req, identity: "second" }, call),
  ]);
  assert.equal(calls, 1);
  assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
  const rejected = outcomes.find((outcome) => outcome.status === "rejected");
  assert.ok(rejected?.status === "rejected" && rejected.reason instanceof BudgetExceededError);
});

test("an in-flight logical request is not sent twice", async () => {
  const req = request("busy");
  await allow(req.service);
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let calls = 0;
  const first = paidRequest(req, async () => {
    calls++;
    started.resolve();
    await finish.promise;
    return { response: "ok" };
  });
  try {
    await started.promise;
    await assert.rejects(paidRequest(req, async () => {
      calls++;
      return { response: "duplicate" };
    }), ReceiptBusyError);
  } finally {
    finish.resolve();
    await first;
  }
  assert.equal(calls, 1);
});

test("an unknown paid outcome is retained and does not promise automatic recovery", async () => {
  const req = request("unknown");
  await allow(req.service);
  let calls = 0;
  let receiptId = 0;
  await assert.rejects(paidRequest(req, async () => {
    calls++;
    throw new Error("connection lost after sending");
  }), (error: unknown) => {
    assert.ok(error instanceof ReceiptUnknownError);
    receiptId = error.receiptId;
    return true;
  });
  await assert.rejects(paidRequest(req, async () => {
    calls++;
    return { response: "duplicate" };
  }), (error: unknown) => error instanceof ReceiptUnknownError
    && error.receiptId === receiptId
    && /manual review/.test(error.message)
    && !/automatically/.test(error.message));
  assert.equal(calls, 1);
  const [attempt] = await sql`SELECT status FROM receipt_attempts WHERE receipt_id = ${receiptId}`;
  assert.equal(attempt.status, "unknown");
});

test("a spending refusal persists a model-specific stop before another request is sent", async () => {
  const req = { ...request("provider-stop"), model: "refused-model" };
  await allow(req.service);
  const refusal = new ProviderRejectedError(`${req.service} HTTP 402: insufficient balance`, 402, false, true);
  await assert.rejects(paidRequest(req, async () => { throw refusal; }), (error: unknown) => error === refusal);
  const [stop] = await sql`SELECT value FROM settings WHERE key = ${providerStopKey(req.service, req.model)}`;
  assert.ok(Date.parse(stop.value.until) > Date.now());
  let calls = 0;
  await assert.rejects(paidRequest({ ...req, identity: "next" }, async () => {
    calls++;
    return { response: "must not be sent" };
  }), BudgetExceededError);
  const other = await paidRequest({ ...req, model: "other-model" }, async () => {
    calls++;
    return { response: "allowed" };
  });
  assert.equal(other.reused, false);
  assert.equal(calls, 1);
});
