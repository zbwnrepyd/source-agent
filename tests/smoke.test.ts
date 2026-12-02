// 冒烟测试：覆盖采集引擎的确定性路径（CRUD / ingest 判重 / 列表 / collect 守卫）。
// 不依赖外网，因此不含真实 RSS 抓取；真实端到端可在 console 的「试抓」里对真实 feed 验证。
//
// 运行（需本地 Postgres，库名以 _test/_ci 结尾）：
//   DATABASE_URL=postgres://127.0.0.1:5432/source_agent_test node --import tests/databases.ts --test
//
// 迁移在此 before 内自行应用（databases.ts 约定不隐式建表）。

import "./databases.ts";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { sql, closeDb } from "../src/db.ts";
import { createCollector } from "../src/engine/impl.ts";

const collector = createCollector();

before(async () => {
  const dir = path.resolve(import.meta.dirname, "../migrations");
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    const body = await readFile(path.join(dir, f), "utf8");
    await sql.unsafe(body);
  }
});

after(async () => {
  await closeDb();
});

test("source CRUD roundtrip", async () => {
  const created = await collector.upsertSource({
    name: "smoke rss",
    kind: "rss",
    config: { feedUrl: "https://example.com/feed.xml" },
  });
  assert.equal(created.name, "smoke rss");
  assert.equal(created.kind, "rss");
  assert.equal(created.enabled, true);

  const got = await collector.getSource(created.id);
  assert.ok(got, "getSource returns the created source");
  assert.equal(got!.id, created.id);

  const listed = await collector.listSources();
  assert.ok(listed.some((s) => s.id === created.id), "listSources contains the source");

  await collector.pauseSource(created.id);
  assert.equal((await collector.getSource(created.id))!.enabled, false);

  await collector.resumeSource(created.id);
  assert.equal((await collector.getSource(created.id))!.enabled, true);

  const updated = await collector.upsertSource({
    id: created.id,
    name: "smoke rss 2",
    kind: "rss",
    config: { feedUrl: "https://example.com/feed2.xml" },
  });
  assert.equal(updated.name, "smoke rss 2");

  await collector.deleteSource(created.id);
  assert.equal(await collector.getSource(created.id), null);
});

test("ingestItems dedup by url-derived identity", async () => {
  const src = await collector.upsertSource({ name: "ingest source", kind: "external", config: {} });
  const r = await collector.ingestItems([
    { sourceId: src.id, url: "https://example.com/a", title: "A" },
    { sourceId: src.id, url: "https://example.com/b", title: "B" },
    { sourceId: src.id, url: "https://example.com/a", title: "A duplicate" },
  ]);
  assert.equal(r.accepted, 2);
  assert.equal(r.duplicated, 1);

  const list = await collector.listItems({ sourceId: src.id });
  assert.equal(list.items.length, 2);

  await collector.deleteSource(src.id);
});

test("collect guards: missing / paused / skipped kinds", async () => {
  const missing = await collector.collect("does-not-exist");
  assert.equal(missing.error, "missing");

  const paused = await collector.upsertSource({
    name: "paused",
    kind: "rss",
    config: { feedUrl: "https://example.com/feed.xml" },
    enabled: false,
  });
  assert.equal((await collector.collect(paused.id)).error, "paused");

  const ext = await collector.upsertSource({ name: "ext", kind: "external", config: {} });
  const extRun = await collector.collect(ext.id);
  assert.equal(extRun.found, 0);
  assert.equal(extRun.created, 0);
  assert.equal(extRun.error, null);

  await collector.deleteSource(paused.id);
  await collector.deleteSource(ext.id);
});
