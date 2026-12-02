import "./databases.ts";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import Fastify from "fastify";
import { registerApi } from "../src/api/index.ts";
import { closeDb, sql } from "../src/db.ts";
import { createCollector } from "../src/engine/impl.ts";
import type { ListItemsResult } from "../src/engine/collector.ts";
import { migrationsDir } from "./databases.ts";

const collector = createCollector();
const sources: string[] = [];

before(async () => {
  for (const file of (await readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort()) {
    await sql.unsafe(await readFile(`${migrationsDir}/${file}`, "utf8"));
  }
});

after(async () => {
  for (const id of sources) await collector.deleteSource(id);
  await closeDb();
});

test("item keyword search matches literal text, filters sources, and pages consistently", async (t) => {
  const first = await collector.upsertSource({ name: "Search fixture A", kind: "external", config: {} });
  const second = await collector.upsertSource({ name: "Search fixture B", kind: "external", config: {} });
  sources.push(first.id, second.id);
  await collector.ingestItems([
    { sourceId: first.id, url: "https://example.com/a", title: "定价决定", summary: "Marginal cost rose 20%_YoY" },
    { sourceId: first.id, url: "https://example.com/b", title: "20%_YOY", summary: "第二例" },
    { sourceId: first.id, url: "https://example.com/c", title: "20XXYoY" },
    { sourceId: second.id, url: "https://example.com/d", title: "20%_YoY" },
  ]);
  const app = Fastify();
  t.after(() => app.close());
  await registerApi(app, collector);

  const query = new URLSearchParams({ q: "20%_yoy", source_id: first.id, limit: "1" });
  const response = await app.inject(`/api/v1/items?${query}`);
  assert.equal(response.statusCode, 200);
  const page = response.json<ListItemsResult>();
  assert.equal(page.items.length, 1);
  assert.ok(page.nextCursor);
  query.set("cursor", page.nextCursor);
  const next = (await app.inject(`/api/v1/items?${query}`)).json<ListItemsResult>();
  assert.deepEqual([...page.items, ...next.items].map((item) => item.url).sort(), [
    "https://example.com/a", "https://example.com/b",
  ]);
  assert.equal(next.nextCursor, null);

  assert.equal((await app.inject("/api/v1/items?q=%20")).statusCode, 400);
});
