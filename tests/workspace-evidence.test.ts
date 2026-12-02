import "./databases.ts";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import Fastify from "fastify";
import { registerApi } from "../src/api/index.ts";
import type { DecisionCase, EvidenceInput, EvidenceNote } from "../src/contracts/workspace.ts";
import { closeDb, sql } from "../src/db.ts";
import { createCollector } from "../src/engine/impl.ts";
import { newArticleId } from "../src/lib/ids.ts";
import { registerWorkspaceEvidence } from "../src/workspace/evidence.ts";
import { migrationsDir } from "./databases.ts";

const app = Fastify();
const sourceId = newArticleId();
const secondSourceId = newArticleId();
const itemIds = Array.from({ length: 3 }, () => newArticleId());
const noteIds = new Set<string>();
const caseIds = new Set<string>();
const evidencePath = "/api/v1/workspace/evidence";
const decisionsPath = "/api/v1/workspace/decisions";
const baseNote = {
  topic: "定价与商业模式", role: "firsthand", excerpt: "最初我们按账号收费。", claim: "初始定价按账号计费。",
} satisfies Partial<EvidenceInput>;
const baseDecision = { title: "改为按使用量定价", choice: "采用用量定价" };

before(async () => {
  for (const file of (await readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort()) {
    await sql.unsafe(await readFile(`${migrationsDir}/${file}`, "utf8"));
  }
  await sql`INSERT INTO sources (id, name, kind) VALUES
    (${sourceId}, 'Evidence fixtures', 'external'), (${secondSourceId}, 'Second evidence source', 'external')`;
  await sql`INSERT INTO items ${sql(itemIds.map((id, index) => ({
    id, source_id: sourceId, url: `https://example.com/material-${index}`, identity_key: id,
    title: index === 0 ? "定价采访" : null,
  })))}`;
  await registerApi(app, createCollector());
  await registerWorkspaceEvidence(app);
});

after(async () => {
  try {
    if (caseIds.size) await sql`DELETE FROM workspace_decisions WHERE id IN ${sql([...caseIds])}`;
    if (noteIds.size) await sql`DELETE FROM workspace_evidence WHERE id IN ${sql([...noteIds])}`;
    await sql`DELETE FROM sources WHERE id IN (${sourceId}, ${secondSourceId})`;
  } finally {
    await app.close();
    await closeDb();
  }
});

async function addNote(itemId: string, fields: Partial<EvidenceInput> = {}): Promise<EvidenceNote> {
  const response = await app.inject({ method: "POST", url: evidencePath, payload: { ...baseNote, itemId, ...fields } });
  assert.equal(response.statusCode, 201, response.body);
  const note = response.json<EvidenceNote>();
  noteIds.add(note.id);
  return note;
}

async function saveDecision(evidenceIds: string[]): Promise<DecisionCase> {
  const response = await app.inject({ method: "POST", url: decisionsPath, payload: { ...baseDecision, evidenceIds } });
  assert.equal(response.statusCode, 201, response.body);
  const decision = response.json<DecisionCase>();
  caseIds.add(decision.id);
  return decision;
}

test("evidence notes retain linked material metadata and can be edited, filtered and deleted", async () => {
  const note = await addNote(itemIds[0]);
  const other = await addNote(itemIds[1], { locator: "第二章" });
  assert.equal(note.sourceId, sourceId);
  assert.equal(note.itemTitle, "定价采访");
  assert.equal(note.itemUrl, "https://example.com/material-0");
  assert.equal(note.locator, "");
  assert.equal(note.speaker, "");
  assert.equal(other.itemTitle, null);

  const change = { ...baseNote, itemId: note.itemId, claim: "更新价格决策证据。", speaker: "张三" };
  const update = await app.inject({ method: "PUT", url: `${evidencePath}/${note.id}`, payload: change });
  assert.equal(update.statusCode, 200, update.body);
  const updated = update.json<EvidenceNote>();
  assert.equal(updated.claim, change.claim);
  assert.equal(updated.createdAt, note.createdAt);
  assert.ok(Date.parse(updated.updatedAt) >= Date.parse(updated.createdAt));

  const listed = await app.inject(`${evidencePath}?item_id=${note.itemId}`);
  assert.equal(listed.statusCode, 200, listed.body);
  assert.deepEqual(listed.json<EvidenceNote[]>(), [updated]);

  const removed = await app.inject({ method: "DELETE", url: `${evidencePath}/${note.id}` });
  assert.equal(removed.statusCode, 204, removed.body);
  assert.deepEqual((await app.inject(`${evidencePath}?item_id=${note.itemId}`)).json(), []);
});

test("evidence notes reject invalid roles, missing materials and reassignment of an existing note", async () => {
  const invalid = await app.inject({ method: "POST", url: evidencePath, payload: { ...baseNote, itemId: itemIds[0], role: "other" } });
  assert.equal(invalid.statusCode, 400, invalid.body);
  assert.match(invalid.json().error, /role/);

  const missing = await app.inject({ method: "POST", url: evidencePath, payload: { ...baseNote, itemId: newArticleId() } });
  assert.equal(missing.statusCode, 400, missing.body);
  assert.match(missing.json().error, /素材/);

  const note = await addNote(itemIds[0]);
  const changed = await app.inject({ method: "PUT", url: `${evidencePath}/${note.id}`, payload: { ...baseNote, itemId: itemIds[1] } });
  assert.equal(changed.statusCode, 409, changed.body);
  assert.match(changed.json().error, /素材/);
});

test("two evidence notes about the same material do not satisfy the decision requirement", async () => {
  const first = await addNote(itemIds[0]);
  const second = await addNote(itemIds[0], { role: "analysis" });
  const sameMaterial = await app.inject({
    method: "POST", url: decisionsPath, payload: { ...baseDecision, evidenceIds: [first.id, second.id] },
  });
  assert.equal(sameMaterial.statusCode, 400, sameMaterial.body);
  assert.match(sameMaterial.json().error, /不同素材/);

  const duplicate = await app.inject({
    method: "POST", url: decisionsPath, payload: { ...baseDecision, evidenceIds: [first.id, first.id] },
  });
  assert.equal(duplicate.statusCode, 400, duplicate.body);
  assert.match(duplicate.json().error, /重复/);
});

test("URL tracking variants across sources count as one decision material", async () => {
  const duplicateItemId = newArticleId();
  await sql`INSERT INTO items (id, source_id, url, identity_key)
    VALUES (${duplicateItemId}, ${secondSourceId}, 'http://www.example.com/material-0?utm_source=newsletter#pricing', 'external-import-key')`;
  const original = await addNote(itemIds[0]);
  const duplicate = await addNote(duplicateItemId);
  assert.notEqual(original.sourceId, duplicate.sourceId);

  const response = await app.inject({
    method: "POST", url: decisionsPath, payload: { ...baseDecision, evidenceIds: [original.id, duplicate.id] },
  });
  if (response.statusCode === 201) caseIds.add(response.json<DecisionCase>().id);
  assert.equal(response.statusCode, 400, response.body);
  assert.match(response.json().error, /不同素材/);
  assert.equal(duplicate.itemIdentityKey, "url:https://example.com/material-0");
  assert.equal(original.itemIdentityKey, duplicate.itemIdentityKey);
});

test("URL fragments explicitly stored as material identities remain separate evidence", async () => {
  const september = newArticleId();
  const november = newArticleId();
  await sql`INSERT INTO items (id, source_id, url, identity_key) VALUES
    (${september}, ${secondSourceId}, 'https://example.com/releases/#september', 'url:https://example.com/releases#september'),
    (${november}, ${secondSourceId}, 'https://example.com/releases/?utm_source=feed#november', 'url:https://example.com/releases#november')`;
  const first = await addNote(september);
  const second = await addNote(november);
  const decision = await saveDecision([first.id, second.id]);
  assert.deepEqual(decision.evidenceIds, [first.id, second.id]);
  assert.equal(first.itemIdentityKey, "url:https://example.com/releases#september");
  assert.equal(second.itemIdentityKey, "url:https://example.com/releases#november");
});

test("decision edits preserve evidence order and allow unknown results or dates", async () => {
  const first = await addNote(itemIds[0]);
  const second = await addNote(itemIds[1]);
  const third = await addNote(itemIds[2]);
  const decision = await saveDecision([second.id, first.id]);
  assert.deepEqual(decision.evidenceIds, [second.id, first.id]);
  assert.equal(decision.decidedAt, null);
  assert.equal(decision.outcome, "");

  const blocked = await app.inject({ method: "DELETE", url: `${evidencePath}/${first.id}` });
  assert.equal(blocked.statusCode, 409, blocked.body);
  assert.match(blocked.json().error, /决策/);

  const update = await app.inject({
    method: "PUT", url: `${decisionsPath}/${decision.id}`,
    payload: { ...baseDecision, decidedAt: "2024-02-29", evidenceIds: [third.id, second.id] },
  });
  assert.equal(update.statusCode, 200, update.body);
  const updated = update.json<DecisionCase>();
  assert.equal(updated.decidedAt, "2024-02-29");
  assert.deepEqual(updated.evidenceIds, [third.id, second.id]);
  const list = await app.inject(decisionsPath);
  assert.equal(list.statusCode, 200, list.body);
  assert.deepEqual(list.json<DecisionCase[]>().find(({ id }) => id === decision.id), updated);
  assert.equal((await app.inject({ method: "DELETE", url: `${evidencePath}/${first.id}` })).statusCode, 204);
});

test("a missing evidence reference rolls back decision creation and edits", async () => {
  const first = await addNote(itemIds[0]);
  const second = await addNote(itemIds[1]);
  const decision = await saveDecision([first.id, second.id]);
  const baseline = await app.inject(decisionsPath);
  const invalid = { ...baseDecision, title: "不可见的标题", evidenceIds: [first.id, newArticleId()] };

  const created = await app.inject({ method: "POST", url: decisionsPath, payload: invalid });
  assert.equal(created.statusCode, 400, created.body);
  assert.match(created.json().error, /证据/);

  const edited = await app.inject({ method: "PUT", url: `${decisionsPath}/${decision.id}`, payload: invalid });
  assert.equal(edited.statusCode, 400, edited.body);
  assert.match(edited.json().error, /证据/);
  assert.deepEqual((await app.inject(decisionsPath)).json(), baseline.json());

  const invalidDate = await app.inject({
    method: "POST", url: decisionsPath,
    payload: { ...baseDecision, evidenceIds: decision.evidenceIds, decidedAt: "2025-02-29" },
  });
  assert.equal(invalidDate.statusCode, 400, invalidDate.body);
  assert.match(invalidDate.json().error, /decidedAt/);
});

test("legacy source deletion preserves materials referenced by evidence", async () => {
  const note = await addNote(itemIds[0]);
  const blocked = await app.inject({ method: "DELETE", url: `/api/v1/sources/${sourceId}` });
  assert.equal(blocked.statusCode, 409, blocked.body);
  assert.deepEqual(blocked.json(), { error: "该信源有已记录证据，无法删除" });
  const evidence = await app.inject(`${evidencePath}?item_id=${note.itemId}`);
  assert.deepEqual(evidence.json<EvidenceNote[]>().find(({ id }) => id === note.id), note);
});
