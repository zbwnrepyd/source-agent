import "./databases.ts";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import Fastify from "fastify";
import { registerApi } from "../src/api/index.ts";
import type { SourceRow } from "../src/connectors/types.ts";
import type { SourceRecord } from "../src/contracts/connector.ts";
import type { WorkspaceSource } from "../src/contracts/workspace.ts";
import { closeDb, sql } from "../src/db.ts";
import { getConnector } from "../src/engine/catalog.ts";
import { createCollector } from "../src/engine/impl.ts";
import { BudgetExceededError } from "../src/providers/receipts.ts";
import { registerWorkspaceSources } from "../src/workspace/sources.ts";
import { migrationsDir } from "./databases.ts";

const app = Fastify();
const collector = createCollector();
const base = "/api/v1/workspace/sources";
const sourceIds = new Set<string>();
const posthog = "commercial-decisions:posthog";

before(async () => {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('source-agent:test-migrations'))`;
    for (const file of (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort()) {
      await tx.unsafe(await readFile(`${migrationsDir}/${file}`, "utf8"));
    }
  });
  await registerApi(app, collector);
  await registerWorkspaceSources(app, collector);
});

after(async () => {
  await app.close();
  for (const id of sourceIds) await collector.deleteSource(id);
  await closeDb();
});

async function directory() {
  const response = await app.inject({ url: base });
  assert.equal(response.statusCode, 200, response.body);
  return response.json<WorkspaceSource[]>();
}

async function manualSource(meta: Record<string, unknown> = {}) {
  const record = await collector.upsertSource({
    name: "Workspace source fixture",
    kind: "rss",
    config: { feedUrl: "https://example.com/private-feed?token=fixture-secret" },
    meta,
  });
  sourceIds.add(record.id);
  return record;
}

test("directory merges all three manifests and manual sources with public fields", async () => {
  const src = await manualSource({ homepage: "https://127.0.0.1/feed", sampleUrl: "https://user:pass@example.com/" });
  const publishedAt = "2026-11-04T12:00:00.000Z";
  await collector.ingestItems([
    { sourceId: src.id, url: "https://example.com/last", publishedAt },
    { sourceId: src.id, url: "https://example.com/first", publishedAt: "2026-11-01T12:00:00Z" },
    { sourceId: src.id, url: "https://example.com/undated" },
  ]);
  const sources = await directory();
  const pending = sources.find((source) => source.key === posthog)!;
  assert.equal(pending.homepage, "https://posthog.com/blog");
  assert.equal(pending.sourceId, null);
  assert.equal(pending.enabled, false);
  assert.equal(pending.lastRunAt, null);
  assert.equal(pending.lastCollection, null);
  assert.ok(sources.some((source) => source.key === "commercial-decisions:pragmatic-engineer"));
  assert.equal(sources.find((source) => source.key === "founder-decisions:crucible")?.archive, true);
  const live = sources.find((source) => source.sourceId === src.id)!;
  assert.equal(live.key, src.id);
  assert.equal(live.homepage, null);
  assert.equal(live.sampleUrl, null);
  assert.equal(live.latestPublishedAt, publishedAt);
  assert.equal(live.nextFetchAt, null);
  assert.doesNotMatch(JSON.stringify(sources), /fixture-secret|"config"|"meta"/);
});

test("concurrent manifest imports return one disabled source and preserve later changes", async () => {
  const run = () => app.inject({ method: "POST", url: `${base}/${posthog}/import` });
  const results = await Promise.all(Array.from({ length: 12 }, run));
  for (const response of results) assert.equal(response.statusCode, 200, response.body);
  const { sourceId } = results[0].json<{ sourceId: string }>();
  sourceIds.add(sourceId);
  assert.ok(results.every((response) => response.json<{ sourceId: string }>().sourceId === sourceId));
  assert.equal((await collector.getSource(sourceId))?.enabled, false);
  const cursor = '{"initializedAt":"fixture"}';
  await sql`UPDATE sources SET enabled = true, cursor = ${cursor},
    meta = meta || '{"description":"已编辑","retained":true}'::jsonb WHERE id = ${sourceId}`;
  assert.deepEqual((await run()).json(), { sourceId });
  const record = await collector.getSource(sourceId);
  assert.equal(record?.cursor, cursor);
  assert.equal(record?.meta.retained, true);
  assert.equal(record?.enabled, true);
  const matches = (await directory()).filter((source) => source.key === posthog);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].description, "已编辑");
  assert.equal((await app.inject({ method: "POST", url: `${base}/unknown/import` })).statusCode, 404);
});

test("legacy source updates preserve the catalog key and allow an idempotent re-import", async () => {
  const key = "commercial-decisions:revenuecat";
  const importSource = async () => {
    const result = await app.inject({ method: "POST", url: `${base}/${key}/import` });
    assert.equal(result.statusCode, 200, result.body);
    const { sourceId } = result.json<{ sourceId: string }>();
    sourceIds.add(sourceId);
    return sourceId;
  };
  const sourceId = await importSource();
  const source = await collector.getSource(sourceId);
  assert.ok(source);
  const cursor = '{"initializedAt":"fixture"}';
  await sql`UPDATE sources SET cursor = ${cursor} WHERE id = ${sourceId}`;
  const update = async (meta?: Record<string, unknown>) => {
    const response = await app.inject({
      method: "PUT", url: `/api/v1/sources/${sourceId}`,
      payload: { name: source.name, kind: source.kind, config: source.config, enabled: false, meta },
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json<SourceRecord>();
  };
  assert.deepEqual((await update()).meta, { sourceKey: key });
  assert.deepEqual((await update({ sourceKey: "different:key", description: "新说明" })).meta, { sourceKey: key, description: "新说明" });
  assert.equal(await importSource(), sourceId);
  assert.equal((await collector.getSource(sourceId))?.cursor, cursor);
  assert.equal((await directory()).find((source) => source.key === key)?.sourceId, sourceId);
});

test("preview reads both a pending manifest and a live source without creating records", async (t) => {
  const key = "commercial-decisions:lenny";
  const urls: string[] = [];
  const url = "https://example.com/preview";
  t.mock.method(getConnector("rss")!, "read", async (source: SourceRow) => {
    urls.push(source.config.feedUrl);
    return { candidates: [{ url, title: "Preview article", publishedAt: new Date() }] };
  });
  const src = await manualSource();
  for (const id of [key, src.id]) {
    const response = await app.inject({ method: "POST", url: `${base}/${id}/preview` });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().candidates[0]?.url, url);
    assert.doesNotMatch(response.body, /fixture-secret/);
  }
  assert.deepEqual(urls, ["https://www.lennysnewsletter.com/feed", src.config.feedUrl]);
  assert.equal((await directory()).find((source) => source.key === key)?.sourceId, null);
  assert.deepEqual((await collector.listItems({ sourceId: src.id })).items, []);
});

test("preview identifies exhausted budget without echoing provider error details", async (t) => {
  t.mock.method(getConnector("rss")!, "read", async () => {
    throw new BudgetExceededError("provider fixture-secret", "day", 10);
  });
  const response = await app.inject({ method: "POST", url: `${base}/commercial-decisions:lenny/preview` });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json(), { candidates: [], warnings: ["付费采集额度不可用，检查额度或服务配置"] });
});

test("editable source fields preserve every unrelated setting", async () => {
  const src = await manualSource({ untouched: "existing metadata" });
  const cursor = '{"initializedAt":"fixture"}';
  await sql`UPDATE sources SET cursor = ${cursor}, enabled = false WHERE id = ${src.id}`;
  const update = (payload: object) => app.inject({ method: "PATCH", url: `${base}/${src.id}`, payload });
  const response = await update({ description: " 新说明 ", group: " 研究分组 ", intervalMinutes: 90 });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().description, "新说明");
  assert.equal(response.json().group, "研究分组");
  assert.equal(response.json().intervalMinutes, 90);
  const record = await collector.getSource(src.id);
  assert.equal(record?.cursor, cursor);
  assert.deepEqual(record?.config, src.config);
  assert.equal(record?.meta.untouched, "existing metadata");
  assert.equal(record?.enabled, false);
  for (const payload of [{ config: {} }, { intervalMinutes: -1 }, { description: "x".repeat(501) }]) {
    assert.equal((await update(payload)).statusCode, 400);
  }
});

test("an interval edit reschedules only enabled healthy sources with an existing schedule", async () => {
  const lastSuccessAt = "2026-11-20T10:00:00.000Z";
  const previous = "2026-11-20T11:05:00.000Z";
  const revised = "2026-11-20T10:20:00.000Z";
  for (const [enabled, failCount, error, nextFetchAt, expected] of [
    [true, 0, null, previous, revised],
    [false, 0, null, previous, previous],
    [true, 1, "failed", previous, previous],
    [true, 0, "budget exhausted", previous, previous],
    [true, 0, null, null, null],
  ] as const) {
    const source = await manualSource();
    await sql`UPDATE sources SET enabled = ${enabled}, fail_count = ${failCount}, last_error = ${error},
      last_success_at = ${lastSuccessAt}, next_fetch_at = ${nextFetchAt} WHERE id = ${source.id}`;
    const update = async (payload: object) => {
      const response = await app.inject({ method: "PATCH", url: `${base}/${source.id}`, payload });
      assert.equal(response.statusCode, 200, response.body);
      return response.json<WorkspaceSource>();
    };
    assert.equal((await update({ intervalMinutes: 60 })).nextFetchAt, nextFetchAt);
    assert.equal((await update({ description: "新说明" })).nextFetchAt, nextFetchAt);
    const changed = await update({ intervalMinutes: 20 });
    assert.equal(changed.intervalMinutes, 20);
    assert.equal(changed.nextFetchAt, expected);
  }
});

test("an ongoing collection uses the newly edited interval when scheduling its next run", async (t) => {
  const source = await manualSource();
  let entered!: () => void;
  let release!: () => void;
  const reading = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  t.mock.method(getConnector("rss")!, "read", async () => {
    entered();
    await gate;
    return { candidates: [] };
  });
  const run = collector.collect(source.id);
  await reading;
  try {
    const response = await app.inject({ method: "PATCH", url: `${base}/${source.id}`, payload: { intervalMinutes: 20 } });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json<WorkspaceSource>().nextFetchAt, null);
  } finally {
    release();
    await run;
  }
  assert.equal((await run).error, null);
  const live = (await directory()).find((entry) => entry.sourceId === source.id)!;
  assert.equal(Date.parse(live.nextFetchAt!) - Date.parse(live.lastSuccessAt!), 20 * 60 * 1000);
});

test("directory retains actual counts from the last successful collection, including zero", async (t) => {
  const src = await manualSource();
  const read = t.mock.method(getConnector("rss")!, "read", async () => ({ candidates: [
    { url: "https://example.com/collected", title: "Collected", publishedAt: new Date() },
  ] }));
  assert.equal((await collector.collect(src.id)).created, 1);
  const live = async () => (await directory()).find((source) => source.sourceId === src.id)!;
  const success = await live();
  assert.deepEqual(success.lastCollection, { found: 1, admitted: 1, created: 1, duplicated: 0 });
  assert.ok(Date.parse(success.nextFetchAt!) > Date.parse(success.lastRunAt!));
  read.mock.mockImplementation(async () => { throw new Error("fixture failed at https://example.com/?token=fixture-secret"); });
  assert.ok((await collector.collect(src.id)).error);
  const failure = await live();
  assert.equal(failure.failCount, 1);
  assert.ok(failure.lastError);
  assert.doesNotMatch(failure.lastError, /fixture-secret/);
  assert.equal(failure.lastSuccessAt, success.lastSuccessAt);
  assert.deepEqual(failure.lastCollection, success.lastCollection);
  read.mock.mockImplementation(async () => ({ candidates: [] }));
  assert.equal((await collector.collect(src.id)).error, null);
  assert.deepEqual((await live()).lastCollection, { found: 0, admitted: 0, created: 0, duplicated: 0 });
});
