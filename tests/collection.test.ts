import "./databases.ts";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { sql, closeDb } from "../src/db.ts";
import { createCollector } from "../src/engine/impl.ts";
import { getConnector } from "../src/engine/catalog.ts";
import { sha256 } from "../src/lib/ids.ts";
import { migrationsDir } from "./databases.ts";
import type { Candidate } from "../src/connectors/types.ts";
import { Agent, MockAgent, type Dispatcher } from "undici";

const collector = createCollector();
const sourceIds: string[] = [];
const day = 86_400_000;

before(async () => {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('source-agent:test-migrations'))`;
    for (const file of (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort()) {
      await tx.unsafe(await readFile(`${migrationsDir}/${file}`, "utf8"));
    }
  });
});

after(async () => {
  for (const id of sourceIds) await collector.deleteSource(id);
  await closeDb();
});

async function source(config: Record<string, unknown> = {}) {
  const record = await collector.upsertSource({
    name: "collection regression",
    kind: "rss",
    config: { feedUrl: "https://example.com/feed.xml", ...config },
  });
  sourceIds.push(record.id);
  return record;
}

function candidate(url: string, overrides: Partial<Candidate> = {}): Candidate {
  return { url, title: "Article title", publishedAt: new Date(), ...overrides };
}

test("repeated listings preserve stored detail, metadata, and publication date", async (t) => {
  const detail = { maxFetches: 1 };
  const src = await source({ detail });
  const url = "https://example.com/preserved-article";
  const publishedAt = new Date(Date.now() - day).toISOString();
  await collector.ingestItems([{
    sourceId: src.id, url, title: "Article title", author: "Original author", body: "Full article body",
    summary: "Stored summary", publishedAt, coverUrl: "https://example.com/cover.jpg",
    meta: { provenance: "original", collectionDetail: { rules: sha256(JSON.stringify(detail)) } },
  }]);
  t.mock.method(getConnector("rss")!, "read", async () => ({ candidates: [candidate(url, { publishedAt: null })] }));

  for (let round = 0; round < 3; round++) {
    const run = await collector.collect(src.id);
    assert.equal(run.error, null);
    const [item] = (await collector.listItems({ sourceId: src.id })).items;
    assert.equal(item.body, "Full article body");
    assert.equal(item.summary, "Stored summary");
    assert.equal(item.author, "Original author");
    assert.equal(item.coverUrl, "https://example.com/cover.jpg");
    assert.equal(item.publishedAt, publishedAt);
    assert.equal(item.meta.provenance, "original");
    assert.deepEqual(item.meta.collectionDetail, { rules: sha256(JSON.stringify(detail)) });
  }
});

test("another source's matching identity cannot bypass the discovery window", async (t) => {
  const foreign = await source();
  const current = await source();
  const url = "https://example.com/shared-old-article";
  const oldDate = new Date(Date.now() - 20 * day);
  await collector.ingestItems([{ sourceId: foreign.id, url, publishedAt: oldDate.toISOString() }]);
  await sql`UPDATE sources SET cursor = ${JSON.stringify({ initializedAt: new Date().toISOString() })} WHERE id = ${current.id}`;
  t.mock.method(getConnector("rss")!, "read", async () => ({ candidates: [candidate(url, { publishedAt: oldDate })] }));

  const run = await collector.collect(current.id);
  assert.equal(run.error, null);
  assert.equal(run.admitted, 0);
  assert.equal((await collector.listItems({ sourceId: current.id })).items.length, 0);
});

test("a failed cursor commit cannot leave partially stored items", async (t) => {
  const src = await source();
  const constraint = `reject_success_${src.id}`;
  await sql.unsafe(`ALTER TABLE sources ADD CONSTRAINT "${constraint}" CHECK (id <> '${src.id}' OR last_success_at IS NULL)`);
  t.mock.method(getConnector("rss")!, "read", async () => ({ candidates: [candidate("https://example.com/atomic-article")] }));
  try {
    const run = await collector.collect(src.id);
    assert.ok(run.error);
    assert.equal(run.created, 0);
    assert.equal((await collector.listItems({ sourceId: src.id })).items.length, 0);
    assert.equal((await collector.getSource(src.id))!.cursor, null);
  } finally {
    await sql.unsafe(`ALTER TABLE sources DROP CONSTRAINT "${constraint}"`);
  }
});

test("concurrent callers through different collectors cannot read the same source twice", async (t) => {
  const src = await source();
  let entered!: () => void;
  let release!: () => void;
  const reading = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let reads = 0;
  t.mock.method(getConnector("rss")!, "read", async () => {
    reads += 1;
    entered();
    await gate;
    return { candidates: [candidate("https://example.com/concurrent-article")] };
  });
  const first = collector.collect(src.id);
  await reading;
  const second = createCollector().collect(src.id);
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.error, null);
  assert.equal(b.error, "busy");
  assert.equal(reads, 1);
  assert.equal((await collector.listItems({ sourceId: src.id })).items.length, 1);
  assert.equal((await collector.getSource(src.id))!.failCount, 0);
  assert.equal((await collector.collect(src.id)).error, null, "the lock is released after completion");
});

test("concurrent external pushes deduplicate without unique-key failures", async () => {
  const src = await source();
  const inputs = [{ sourceId: src.id, url: "https://example.com/concurrent-push", title: "Pushed article" }];
  const results = await Promise.all(Array.from({ length: 5 }, () => createCollector().ingestItems(inputs)));
  assert.equal(results.reduce((n, result) => n + result.accepted, 0), 1);
  assert.equal(results.reduce((n, result) => n + result.duplicated, 0), 4);
});

test("an invalid item cannot partially commit a push batch", async () => {
  const src = await source();
  await assert.rejects(collector.ingestItems([
    { sourceId: src.id, url: "https://example.com/valid-batch-item" },
    { sourceId: "missing-source", url: "https://example.com/invalid-batch-item" },
  ]));
  assert.equal((await collector.listItems({ sourceId: src.id })).items.length, 0);
});

test("a read failure preserves cursor and a later success resets failures", async (t) => {
  const src = await source();
  const cursor = JSON.stringify({ initializedAt: new Date().toISOString(), lastOkAt: "earlier" });
  await sql`UPDATE sources SET cursor = ${cursor} WHERE id = ${src.id}`;
  const read = t.mock.method(getConnector("rss")!, "read", async () => { throw new Error("fixture read failed"); });
  assert.equal((await collector.collect(src.id)).error, "fixture read failed");
  assert.equal((await collector.getSource(src.id))!.cursor, cursor);
  assert.equal((await collector.getSource(src.id))!.failCount, 1);
  read.mock.mockImplementation(async () => ({ candidates: [] }));
  assert.equal((await collector.collect(src.id)).error, null);
  assert.equal((await collector.getSource(src.id))!.failCount, 0);
});

test("a listing connection reset gets an earlier scheduled retry and preserves the cursor", async (t) => {
  const origin = "https://93.184.216.34";
  const agent = new MockAgent();
  agent.disableNetConnect();
  t.after(() => agent.close());
  t.mock.method(Agent.prototype, "dispatch", (opts: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) =>
    agent.get(String(opts.origin)).dispatch(opts, handler));
  agent.get(origin).intercept({ path: "/feed.xml" })
    .replyWithError(Object.assign(new Error("fixture connection reset"), { code: "ECONNRESET" })).times(4);
  agent.get(origin).intercept({ path: "/feed.xml" }).reply(200,
    `<rss version="2.0"><channel><item><title>Recovered article</title><link>${origin}/article</link>
    <pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`);

  const src = await source({ feedUrl: `${origin}/feed.xml` });
  const cursor = JSON.stringify({ initializedAt: new Date().toISOString() });
  await sql`UPDATE sources SET cursor = ${cursor}, interval_minutes = 720 WHERE id = ${src.id}`;
  const delayMinutes = async () => {
    const [row] = await sql<{ minutes: number }[]>`
      SELECT (EXTRACT(EPOCH FROM next_fetch_at - last_run_at) / 60)::int AS minutes
      FROM sources WHERE id = ${src.id}`;
    return row!.minutes;
  };

  for (const [failCount, minutes] of [[1, 5], [2, 10]]) {
    assert.match((await collector.collect(src.id)).error ?? "", /ECONNRESET/);
    const failed = (await collector.getSource(src.id))!;
    assert.match(failed.lastError ?? "", /ECONNRESET/);
    assert.equal(failed.cursor, cursor);
    assert.equal(failed.failCount, failCount);
    assert.equal(await delayMinutes(), minutes);
  }

  const recovered = await collector.collect(src.id);
  assert.equal(recovered.error, null);
  assert.equal(recovered.created, 1);
  assert.equal((await collector.getSource(src.id))!.failCount, 0);
  assert.equal(await delayMinutes(), 720);
  agent.assertNoPendingInterceptors();
});

test("unimplemented WeChat collection reports an error and backs off", async () => {
  const src = await collector.upsertSource({ name: "unsupported WeChat", kind: "mp_account", config: { ghid: "fixture" } });
  sourceIds.push(src.id);
  const run = await collector.collect(src.id);
  assert.match(run.error ?? "", /not implemented/i);
  const record = (await collector.getSource(src.id))!;
  assert.equal(record.failCount, 1);
  assert.match(record.lastError ?? "", /not implemented/i);
  const [row] = await sql`SELECT next_fetch_at > now() AS deferred FROM sources WHERE id = ${src.id}`;
  assert.equal(row.deferred, true);
});

test("editing a source during collection cannot replace the active snapshot", async (t) => {
  const src = await source();
  let entered!: () => void;
  let release!: () => void;
  const reading = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  t.mock.method(getConnector("rss")!, "read", async () => {
    entered();
    await gate;
    return { candidates: [] };
  });
  const run = collector.collect(src.id);
  await reading;
  try {
    await assert.rejects(collector.upsertSource({
      id: src.id, name: "replacement feed", kind: "rss", config: { feedUrl: "https://example.com/replacement.xml" },
    }), (error: unknown) => error instanceof Error && "statusCode" in error && error.statusCode === 409);
  } finally {
    release();
    await run;
  }
  assert.equal((await collector.getSource(src.id))!.config.feedUrl, "https://example.com/feed.xml");
});

test("collection config changes reset cursor while operational edits preserve it", async () => {
  const src = await source();
  const cursor = JSON.stringify({ initializedAt: new Date().toISOString(), lastTweetId: "9000" });
  await sql`UPDATE sources SET cursor = ${cursor}, fail_count = 2, last_error = 'previous failure' WHERE id = ${src.id}`;
  const renamed = await collector.upsertSource({
    id: src.id, name: "renamed", kind: src.kind, config: src.config, intervalMinutes: 15,
  });
  assert.equal(renamed.cursor, cursor);
  assert.equal(renamed.failCount, 2);
  const changed = await collector.upsertSource({
    id: src.id, name: "renamed", kind: src.kind, config: { feedUrl: "https://example.com/new-feed.xml" },
  });
  assert.equal(changed.cursor, null);
  assert.equal(changed.failCount, 0);
  assert.equal(changed.lastError, null);
});

test("reversed concurrent push batches use a consistent database lock order", async () => {
  const src = await source();
  const functionName = `slow_insert_${src.id}`;
  const triggerName = `slow_trigger_${src.id}`;
  await sql.unsafe(`CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.source_id = '${src.id}' THEN PERFORM pg_sleep(0.04); END IF; RETURN NEW; END $$;
    CREATE TRIGGER ${triggerName} BEFORE INSERT ON items FOR EACH ROW EXECUTE FUNCTION ${functionName}()`);
  try {
    const a = { sourceId: src.id, url: "https://example.com/lock-a" };
    const b = { sourceId: src.id, url: "https://example.com/lock-b" };
    const results = await Promise.all([
      collector.ingestItems([a, b]), createCollector().ingestItems([b, a]),
    ]);
    assert.equal(results.reduce((n, r) => n + r.accepted, 0), 2);
    assert.equal(results.reduce((n, r) => n + r.duplicated, 0), 2);
  } finally {
    await sql.unsafe(`DROP TRIGGER ${triggerName} ON items; DROP FUNCTION ${functionName}()`);
  }
});

test("pagination does not lose rows at PostgreSQL microsecond precision", async () => {
  const src = await source();
  await collector.ingestItems(Array.from({ length: 3 }, (_, index) => ({
    sourceId: src.id, url: `https://example.com/precise-time-${index}`,
  })));
  await sql`UPDATE items SET created_at = '2026-11-19T00:00:00.123456Z'::timestamptz WHERE source_id = ${src.id}`;
  const first = await collector.listItems({ sourceId: src.id, limit: 1 });
  const second = await collector.listItems({ sourceId: src.id, limit: 1, cursor: first.nextCursor! });
  const third = await collector.listItems({ sourceId: src.id, limit: 1, cursor: second.nextCursor! });
  assert.equal(first.items.length, 1);
  assert.equal(second.items.length, 1);
  assert.equal(third.items.length, 1);
  assert.equal(new Set([...first.items, ...second.items, ...third.items].map((item) => item.id)).size, 3);
  assert.equal(third.nextCursor, null);
});

test("real RSS parsing and repeated 304 responses retain the conditional cursor", async (t) => {
  const origin = "https://93.184.216.34";
  const agent = new MockAgent();
  agent.disableNetConnect();
  t.after(() => agent.close());
  t.mock.method(Agent.prototype, "dispatch", (opts: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) => agent.get(String(opts.origin)).dispatch(opts, handler));
  const feed = `<rss version="2.0"><channel><title>Fixture</title><item>
    <title>Fixture article</title><link>${origin}/rss-article</link>
    <pubDate>${new Date().toUTCString()}</pubDate><description>Fixture body</description>
    </item></channel></rss>`;
  agent.get(origin).intercept({ path: "/feed.xml" }).reply(200, feed, {
    headers: { "content-type": "application/rss+xml", etag: '"fixture-v1"' },
  }).times(2);
  agent.get(origin).intercept({ path: "/feed.xml", headers: { "if-none-match": '"fixture-v1"' } })
    .reply(304, "", { headers: { etag: '"fixture-v1"' } }).times(2);
  const src = await collector.upsertSource({
    name: "actual RSS", kind: "rss", config: { feedUrl: `${origin}/feed.xml`, summaryIsBody: true },
  });
  sourceIds.push(src.id);
  for (let round = 0; round < 4; round++) {
    const run = await collector.collect(src.id);
    assert.equal(run.error, null);
    assert.equal(run.created, round === 0 ? 1 : 0);
    if (round > 0) {
      assert.equal(JSON.parse((await collector.getSource(src.id))!.cursor!).rss.etag, '"fixture-v1"');
    }
  }
  assert.equal((await collector.listItems({ sourceId: src.id })).items[0].body, "Fixture body");
  agent.assertNoPendingInterceptors();
});

test("RSS body image URLs preserve query parameters in preview and stored items", async (t) => {
  const origin = "https://93.184.216.34";
  const agent = new MockAgent();
  agent.disableNetConnect();
  t.after(() => agent.close());
  t.mock.method(Agent.prototype, "dispatch", (opts: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) => agent.get(String(opts.origin)).dispatch(opts, handler));
  const feed = `<rss version="2.0"><channel><item>
    <title>Article</title><link>${origin}/article</link><pubDate>${new Date().toUTCString()}</pubDate>
    <content:encoded><![CDATA[<p>Article text</p><img src="${origin}/cover.png?width=100&amp;quality=70">]]></content:encoded>
    </item></channel></rss>`;
  agent.get(origin).intercept({ path: "/images.xml" }).reply(200, feed).times(2);
  const input = { name: "RSS images", kind: "rss", config: { feedUrl: `${origin}/images.xml`, summaryIsBody: true } };
  const coverUrl = `${origin}/cover.png?width=100&quality=70`;
  assert.equal((await collector.preview(input)).candidates[0]?.coverUrl, coverUrl);
  const src = await collector.upsertSource(input);
  sourceIds.push(src.id);
  assert.equal((await collector.collect(src.id)).error, null);
  assert.equal((await collector.listItems({ sourceId: src.id })).items[0]?.coverUrl, coverUrl);
});

test("RSS falls back to a body image when an enclosure concatenates two URLs", async (t) => {
  const origin = "https://93.184.216.34";
  const agent = new MockAgent();
  agent.disableNetConnect();
  t.after(() => agent.close());
  t.mock.method(Agent.prototype, "dispatch", (opts: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) => agent.get(String(opts.origin)).dispatch(opts, handler));
  const feed = `<rss version="2.0"><channel><item>
    <title>Article</title><link>${origin}/article</link><pubDate>${new Date().toUTCString()}</pubDate>
    <enclosure type="image/png" url="${origin}https://images.example.com/broken.png" />
    <content:encoded><![CDATA[<p>Article text</p><img src="${origin}/cover.png">]]></content:encoded>
    </item></channel></rss>`;
  agent.get(origin).intercept({ path: "/broken-image.xml" }).reply(200, feed).times(2);
  const input = { name: "RSS broken image", kind: "rss", config: { feedUrl: `${origin}/broken-image.xml`, summaryIsBody: true } };
  assert.equal((await collector.preview(input)).candidates[0]?.coverUrl, `${origin}/cover.png`);
  const src = await collector.upsertSource(input);
  sourceIds.push(src.id);
  assert.equal((await collector.collect(src.id)).error, null);
  assert.equal((await collector.listItems({ sourceId: src.id })).items[0]?.coverUrl, `${origin}/cover.png`);
});

test("real web and JSON readers collect and deduplicate through the HTTP boundary", async (t) => {
  const origin = "https://93.184.216.34";
  const agent = new MockAgent();
  agent.disableNetConnect();
  t.after(() => agent.close());
  t.mock.method(Agent.prototype, "dispatch", (opts: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) => agent.get(String(opts.origin)).dispatch(opts, handler));
  agent.get(origin).intercept({ path: "/news" }).reply(200,
    `<article><a href="/web-article">Web fixture article</a><time datetime="${new Date().toISOString()}"></time></article>`,
    { headers: { "content-type": "text/html" } }).times(2);
  agent.get(origin).intercept({ path: "/posts.json" }).reply(200, JSON.stringify([
    { title: "JSON fixture article", url: `${origin}/json-article`, publishedAt: new Date().toISOString(), summary: "JSON body" },
  ]), { headers: { "content-type": "application/json" } }).times(2);
  for (const input of [
    { name: "actual web", kind: "web_list", config: { url: `${origin}/news`, itemSelector: "article", linkSelector: "a", publishedAtSelector: "time" } },
    { name: "actual JSON", kind: "json_list", config: { url: `${origin}/posts.json`, titlePaths: ["title"], urlTemplate: "{url}", publishedAtPath: "publishedAt", summaryPaths: ["summary"], summaryIsBody: true } },
  ]) {
    const src = await collector.upsertSource(input);
    sourceIds.push(src.id);
    assert.equal((await collector.collect(src.id)).created, 1);
    assert.equal((await collector.collect(src.id)).duplicated, 1);
    assert.equal((await collector.listItems({ sourceId: src.id })).items.length, 1);
  }
  agent.assertNoPendingInterceptors();
});

test("collector rejects invalid direct inputs before touching the database", async () => {
  for (const input of [
    [{ sourceId: "does-not-exist", url: "file:///tmp/article" }],
    [{ sourceId: "does-not-exist", url: "https://example.com/a", publishedAt: "not-a-date" }],
  ]) {
    await assert.rejects(collector.ingestItems(input), (error: unknown) => error instanceof Error && "statusCode" in error && error.statusCode === 400);
  }
  await assert.rejects(collector.listItems({ limit: 1.5 }), (error: unknown) => error instanceof Error && "statusCode" in error && error.statusCode === 400);
  for (const cursor of ["0000-01-01T00:00:00Z|id", "2026-11-19T00:00:00+23:00|id"]) {
    await assert.rejects(collector.listItems({ cursor }), (error: unknown) => error instanceof Error && "statusCode" in error && error.statusCode === 400);
  }
});
