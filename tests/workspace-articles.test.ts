import "./databases.ts";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import Fastify from "fastify";
import { Agent, MockAgent, type Dispatcher } from "undici";
import type { WorkspaceArticles, WorkspaceSource } from "../src/contracts/workspace.ts";
import { closeDb, sql } from "../src/db.ts";
import { getConnector } from "../src/engine/catalog.ts";
import { createCollector } from "../src/engine/impl.ts";
import { runArticleTranslationWorker, translateNextArticle } from "../src/workspace/article-translation-worker.ts";
import { registerWorkspaceSources } from "../src/workspace/sources.ts";
import { migrationsDir } from "./databases.ts";

const app = Fastify();
const collector = createCollector();
const base = "/api/v1/workspace/sources";
const pendingKey = "commercial-decisions:posthog";
const sourceIds = new Set<string>();
const paragraph = "The team selected its customer onboarding process after analyzing how readers compared pricing, support availability and product documentation. They launched the workflow in several small cohorts to learn which practices could remain once the business expanded into other markets.";

before(async () => {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('source-agent:test-migrations'))`;
    for (const file of (await readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort()) {
      await tx.unsafe(await readFile(`${migrationsDir}/${file}`, "utf8"));
    }
  });
  await registerWorkspaceSources(app, collector);
});

after(async () => {
  await app.close();
  await sql`DELETE FROM workspace_source_article_samples WHERE source_key IN ${sql([pendingKey, ...sourceIds])}`;
  for (const id of sourceIds) await collector.deleteSource(id);
  await closeDb();
});

async function articles(key: string, refresh = false) {
  const response = await app.inject({ method: refresh ? "POST" : "GET", url: `${base}/${key}/articles${refresh ? "/refresh" : ""}` });
  assert.equal(response.statusCode, 200, response.body);
  return response.json<WorkspaceArticles>();
}

test("a DeepSeek sample runs concurrently and counts each unique article only once", async (t) => {
  const source = await collector.upsertSource({ name: "DeepSeek sample", kind: "external", config: {} });
  const inputs = ["Pricing research", "Pricing experiments", "Pricing outcomes", "Pricing review"].map((title, index) => ({
    url: `https://example.com/deepseek-${index}`, title, body: paragraph,
  }));
  t.after(async () => {
    for (const { title, body } of inputs) {
      await sql`DELETE FROM article_translations WHERE content_key = article_translation_key(${title}, ${body})`;
    }
    await collector.deleteSource(source.id);
  });
  await collector.ingestItems([
    ...inputs.map((article) => ({ sourceId: source.id, ...article })),
    { sourceId: source.id, ...inputs[0], url: "https://example.com/deepseek-copy" },
  ]);
  const previous = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test-only";
  t.after(() => {
    if (previous === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = previous;
  });
  const seen: string[] = [];
  let active = 0;
  let peak = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const input = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
    seen.push(input.title);
    peak = Math.max(peak, ++active);
    await delay(20);
    active -= 1;
    return Response.json({
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify({
        language: "en", title: "定价研究", paragraphs: ["团队比较了多种定价方案。"],
      }) } }],
    });
  });
  const errors: unknown[] = [];
  const results = await runArticleTranslationWorker("deepseek-flash", AbortSignal.timeout(10_000), (error) => errors.push(error), { pilotRequests: 3 });
  assert.equal(results.requests, 3);
  assert.equal(results.translated, 3);
  assert.equal(new Set(seen).size, 3);
  assert.equal(peak, 3);
  assert.deepEqual(errors, []);
});

test("one saved translation serves collected and cached articles while their original text remains available", async () => {
  const source = await collector.upsertSource({ name: "Translation source", kind: "external", config: {} });
  sourceIds.add(source.id);
  const original = { title: "A product pricing decision", body: paragraph };
  const cached = { ...original, url: "https://example.com/cached-translation", publishedAt: null };
  await collector.ingestItems([{ sourceId: source.id, url: "https://example.com/stored-translation", ...original }]);
  await sql`INSERT INTO workspace_source_article_samples (source_key, articles, checked_at)
    VALUES (${source.id}, ${sql.json([cached])}, now())`;
  const translation = { title: "一次产品定价决策", body: "团队为产品选择了新的定价方案。" };
  let calls = 0;
  const generate = async () => { calls += 1; return { language: "en", title: translation.title, paragraphs: [translation.body] }; };
  try {
    assert.equal(await translateNextArticle(generate), true);
    assert.equal(await translateNextArticle(generate), false);
    assert.equal(calls, 1);
    const [item] = (await collector.listItems({ sourceId: source.id })).items;
    assert.equal(item.title, original.title);
    assert.equal(item.body, original.body);
    assert.deepEqual(item.translation, translation);
    const result = await articles(source.id);
    assert.equal(result.articles.length, 2);
    for (const article of result.articles) {
      assert.equal(article.title, original.title);
      assert.equal(article.body, original.body);
      assert.deepEqual(article.translation, translation);
    }
    await sql`UPDATE items SET body = ${original.body + " A new paragraph was added."} WHERE id = ${item.id}`;
    assert.equal((await collector.listItems({ sourceId: source.id })).items[0].translation, undefined);
  } finally {
    await sql`DELETE FROM article_translations WHERE content_key = article_translation_key(${original.title}, ${original.body})`;
  }
});

test("article listing uses stored title and real cleaned body, deduplicated by URL and sorted by publication", async () => {
  const source = await collector.upsertSource({ name: "Long articles", kind: "external", config: {} });
  sourceIds.add(source.id);
  await collector.ingestItems([
    { sourceId: source.id, url: "https://example.com/old", title: "Older", body: "The authors published a short standalone article about the team's choice of pricing.", publishedAt: "2026-11-01T01:00:00Z" },
    { sourceId: source.id, url: "https://example.com/new?utm_source=rss", title: "Newer", body: `<p>${paragraph}</p><script>discard</script><p>Second paragraph.</p>`, publishedAt: "2026-11-20T01:00:00Z" },
    { sourceId: source.id, url: "https://example.com/new", identityKey: "older-duplicate", title: "Duplicate", body: paragraph, publishedAt: "2026-11-10T01:00:00Z" },
    { sourceId: source.id, url: "https://example.com/summary-only", title: "Summary only", summary: paragraph, publishedAt: "2026-11-21T01:00:00Z" },
    { sourceId: source.id, url: "https://www.youtube.com/watch?v=report", title: "Video", body: paragraph, publishedAt: "2026-11-21T01:00:00Z" },
  ]);
  const result = await articles(source.id);
  assert.equal(result.canRefresh, false);
  assert.equal(result.checkedAt, null);
  assert.deepEqual(result.articles.map((article) => article.title), ["Newer", "Older"]);
  assert.equal(result.articles[0].publishedAt, "2026-11-20T01:00:00.000Z");
  assert.equal(result.articles[0].body, `${paragraph}\nSecond paragraph.`);
  const directory = await app.inject({ url: base });
  assert.equal(directory.json().find((entry: { sourceId: string }) => entry.sourceId === source.id).hasArticles, true);
});

test("the directory finds the same readable article as the source page after four newer intros", async () => {
  const source = await collector.upsertSource({ name: "Mixed material", kind: "external", config: {} });
  sourceIds.add(source.id);
  await collector.ingestItems([
    { sourceId: source.id, url: "https://example.com/article", title: "Readable article", body: paragraph, publishedAt: "2026-11-01T00:00:00Z" },
    ...[10, 11, 12, 13].map((day) => ({
      sourceId: source.id, url: `https://example.com/intro-${day}`, title: "Intro only",
      body: paragraph, summary: paragraph, publishedAt: `2026-11-${day}T00:00:00Z`,
    })),
  ]);

  assert.deepEqual((await articles(source.id)).articles.map((article) => article.title), ["Readable article"]);
  const directory = await app.inject({ url: base });
  assert.equal(directory.json<WorkspaceSource[]>().find((entry) => entry.key === source.id)?.hasArticles, true);
});

test("an explicit program source stays out of article reading regardless of its display text", async (t) => {
  const source = await collector.upsertSource({
    name: "Interview program", kind: "rss", config: { feedUrl: "https://example.com/podcast.xml" },
    meta: { contentKind: "program", material: "访谈录音与节目说明" },
  });
  sourceIds.add(source.id);
  await collector.ingestItems([{ sourceId: source.id, url: "https://example.com/episode", title: "Episode", body: paragraph }]);
  const read = t.mock.method(getConnector("rss")!, "read", async () => ({ candidates: [] }));

  const directory = await app.inject({ url: base });
  const entry = directory.json<WorkspaceSource[]>().find((item) => item.key === source.id);
  assert.equal(entry?.contentKind, "program");
  assert.equal(entry.material, "访谈录音与节目说明");
  assert.equal(entry.hasArticles, false);
  const result = await articles(source.id, true);
  assert.equal(result.canRefresh, false);
  assert.deepEqual(result.articles, []);
  assert.equal(read.mock.callCount(), 0);
});

test("public refresh reads body pages, skips a paywall and persists its sample without importing the source", async (t) => {
  const origin = "https://93.184.216.34";
  const agent = new MockAgent();
  agent.disableNetConnect();
  t.after(() => agent.close());
  t.mock.method(Agent.prototype, "dispatch", (opts: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) =>
    agent.get(String(opts.origin)).dispatch(opts, handler));
  const body = `<html><head><title>Real article</title><meta property="article:published_time" content="2026-11-21T01:00:00Z"></head><body><article><h1>Real article</h1><p>${paragraph}</p><p>This is the second paragraph of the original article.</p></article></body></html>`;
  agent.get(origin).intercept({ path: "/article" }).reply(200, body, { headers: { "content-type": "text/html" } });
  agent.get(origin).intercept({ path: "/paywall" }).reply(200, body.replace("</head>", `<script type="application/ld+json">{"isAccessibleForFree":"false"}</script></head>`), { headers: { "content-type": "text/html" } });
  const read = t.mock.method(getConnector("rss")!, "read", async () => ({ candidates: [
    { url: `${origin}/article`, title: "Real article", publishedAt: new Date("2026-11-20T01:00:00Z"), excerpt: "Summary is not the body." },
    { url: `${origin}/paywall`, title: "Paywall", publishedAt: new Date("2026-11-21T01:00:00Z") },
    { url: "https://youtu.be/watch", title: "Video", bodyText: paragraph },
  ] }));
  assert.deepEqual(await articles(pendingKey), { articles: [], canRefresh: true, checkedAt: null, message: null });
  const refreshed = await articles(pendingKey, true);
  assert.ok(refreshed.checkedAt);
  assert.deepEqual(refreshed.articles.map((article) => article.title), ["Real article"]);
  assert.equal(refreshed.articles[0].publishedAt, "2026-11-21T01:00:00.000Z");
  assert.match(refreshed.articles[0].body, /second paragraph of the original article/);
  assert.doesNotMatch(refreshed.articles[0].body, /Summary is not the body/);
  assert.deepEqual(await articles(pendingKey), refreshed);
  assert.equal((await collector.listSources()).some((source) => source.meta.sourceKey === pendingKey), false);
  const directory = await app.inject({ url: base });
  assert.equal(directory.json().find((entry: { key: string }) => entry.key === pendingKey).hasArticles, true);

  read.mock.mockImplementation(async () => { throw new Error("fixture-secret"); });
  const failed = await articles(pendingKey, true);
  assert.ok(failed.message);
  assert.doesNotMatch(failed.message, /fixture-secret/);
  assert.deepEqual(failed.articles, refreshed.articles);
  assert.deepEqual(await articles(pendingKey), failed);
  agent.assertNoPendingInterceptors();
});

test("podcast-only and paid listing sources cannot be refreshed from the article page", async (t) => {
  const paid = await collector.upsertSource({ name: "Paid source", kind: "web_list", config: { url: "https://r.jina.ai/https://example.com/" } });
  sourceIds.add(paid.id);
  const web = t.mock.method(getConnector("web_list")!, "read", async () => { throw new Error("unexpected network call"); });
  const rss = t.mock.method(getConnector("rss")!, "read", async () => { throw new Error("unexpected network call"); });
  for (const key of ["founder-decisions:late", paid.id]) {
    const result = await articles(key, true);
    assert.equal(result.canRefresh, false);
    assert.deepEqual(result.articles, []);
  }
  assert.equal(web.mock.callCount(), 0);
  assert.equal(rss.mock.callCount(), 0);
});

test("the text around a sign-in form at the article URL does not become its body", async (t) => {
  const origin = "https://93.184.216.34";
  const source = await collector.upsertSource({ name: "Guarded article", kind: "rss", config: { feedUrl: `${origin}/feed.xml` } });
  sourceIds.add(source.id);
  const agent = new MockAgent();
  agent.disableNetConnect();
  t.after(() => agent.close());
  t.mock.method(Agent.prototype, "dispatch", (opts: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) =>
    agent.get(String(opts.origin)).dispatch(opts, handler));
  agent.get(origin).intercept({ path: "/article" }).reply(200,
    `<html><head><title>Sign in</title></head><body><main><h1>Sign in</h1><form><input type="password"></form><p>${paragraph}</p></main></body></html>`,
    { headers: { "content-type": "text/html" } });
  t.mock.method(getConnector("rss")!, "read", async () => ({ candidates: [{ url: `${origin}/article`, title: "Article behind a login" }] }));

  const result = await articles(source.id, true);
  assert.deepEqual(result.articles, []);
  assert.ok(result.checkedAt);
  agent.assertNoPendingInterceptors();
});

test("article samples preserve paragraphs from full RSS bodies", async (t) => {
  const source = await collector.upsertSource({
    name: "Article feed",
    kind: "rss",
    config: { feedUrl: "https://example.com/articles.xml" },
  });
  sourceIds.add(source.id);
  const secondParagraph = "The original second paragraph describes how that choice played out.";
  t.mock.method(getConnector("rss")!, "read", async () => ({ candidates: [{
    url: "https://example.com/decision",
    title: "The decision",
    bodyHtml: `<p>${paragraph}</p><p>${secondParagraph}</p>`,
    bodyText: `${paragraph} ${secondParagraph}`,
  }] }));

  const result = await articles(source.id, true);
  assert.equal(result.articles[0]?.body, `${paragraph}\n${secondParagraph}`);
});
