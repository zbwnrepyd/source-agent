import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { translateArticle } from "../src/content/article-translations.ts";

test("translates the title and every paragraph, including paragraphs beyond one model batch", async () => {
  const first = "The team changed its pricing after talking to customers. ".repeat(40).trim();
  const second = "The new pricing went live a month later. ".repeat(45).trim();
  const article = { title: "Changing prices", body: `${first}\n\n${second}\n\nBy the end of the year, sales increased.` };
  const submitted: string[] = [];
  const result = await translateArticle(article, async ({ title, paragraphs }) => {
    submitted.push(...paragraphs);
    return { language: "en", title: title ? "调整价格" : undefined, paragraphs: paragraphs.map(() => "译文") };
  });
  assert.deepEqual(submitted, article.body.split("\n\n"));
  assert.deepEqual(result, { title: "调整价格", body: "译文\n\n译文\n\n译文" });
});

test("skips Chinese text and text the model identifies as another language", async () => {
  let calls = 0;
  const generate = async () => { calls += 1; return { language: "other" }; };
  assert.equal(await translateArticle({ title: "发布说明", body: "公司发布了新版 AI 助手，客户可以今天开始使用。" }, generate), null);
  assert.equal(calls, 0);
  assert.equal(await translateArticle({ title: "Les prix", body: "Notre équipe a changé ses tarifs après avoir parlé avec ses clients." }, generate), null);
  assert.equal(calls, 1);
});

test("rejects an incomplete translation so it cannot be saved as the full article", async () => {
  await assert.rejects(translateArticle({ title: "Changing prices", body: "The company changed its prices.\n\nSales increased." }, async () => ({
    language: "en", title: "调整价格", paragraphs: ["公司调整了价格。"],
  })), /incomplete/i);
});

test("whole-article mode sends the title and all paragraphs in a single request", async () => {
  const paragraphs = ["The company changed its pricing. ".repeat(100).trim(), "Sales grew after the change."];
  let calls = 0;
  const result = await translateArticle({ title: "Pricing changes", body: paragraphs.join("\n\n") }, async (input) => {
    calls += 1;
    assert.deepEqual(input, { title: "Pricing changes", paragraphs });
    return { language: "en", title: "定价调整", paragraphs: ["公司调整了定价。", "调整后销量增长。"] };
  }, "whole");
  assert.equal(calls, 1);
  assert.deepEqual(result, { title: "定价调整", body: "公司调整了定价。\n\n调整后销量增长。" });
});

test("a failed whole-article translation is retried in chunks without dropping paragraphs", async () => {
  const paragraphs = ["The new pricing policy took effect this week. ".repeat(60).slice(0, 2390).trim(), "The sales team collected feedback."];
  const batchLengths: number[] = [];
  const result = await translateArticle({ title: "Pricing policy", body: paragraphs.join("\n\n") }, async (request) => {
    batchLengths.push(request.paragraphs.length);
    if (batchLengths.length === 1) return { language: "en", title: "定价政策", paragraphs: ["合并了段落的回复。"] };
    return {
      language: "en", title: request.title ? "定价政策" : undefined,
      paragraphs: [request.title ? "新定价政策本周生效。" : "销售团队收集了反馈。"],
    };
  }, "whole-with-chunk-retry");
  assert.deepEqual(batchLengths, [2, 1, 1]);
  assert.deepEqual(result, { title: "定价政策", body: "新定价政策本周生效。\n\n销售团队收集了反馈。" });
});

test("DeepSeek requests Flash without thinking and returns the billed token counts", async (t) => {
  const { deepSeekArticleTranslator } = await import("../src/providers/deepseek.ts");
  const translation = { language: "en", title: "调查结果", paragraphs: ["团队展开调查。"] };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer test-only");
    const request = JSON.parse(String(init.body));
    assert.equal(request.model, "deepseek-flash");
    assert.deepEqual(request.thinking, { type: "disabled" });
    assert.deepEqual(request.response_format, { type: "json_object" });
    assert.deepEqual(JSON.parse(request.messages[1].content), {
      title: "Survey results",
      paragraphs: ["The team conducted a survey."],
    });
    return Response.json({
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(translation) } }],
      usage: { prompt_tokens: 300, prompt_cache_hit_tokens: 100, prompt_cache_miss_tokens: 200, completion_tokens: 20 },
    });
  });
  const measured: unknown[] = [];
  const generate = deepSeekArticleTranslator("test-only", new AbortController().signal, (usage) => measured.push(usage));
  assert.deepEqual(await generate({ title: "Survey results", paragraphs: ["The team conducted a survey."] }), translation);
  assert.deepEqual(measured, [{ cachedInput: 100, uncachedInput: 200, output: 20 }]);
});

test("DeepSeek stops on an account error and rejects truncated completions", async (t) => {
  const { DeepSeekTranslationError, deepSeekArticleTranslator } = await import("../src/providers/deepseek.ts");
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response("provider details", { status: 402 }));
  const generate = deepSeekArticleTranslator("test-only", new AbortController().signal);
  const article = { title: "Survey results", paragraphs: ["The team conducted a survey."] };
  await assert.rejects(generate(article), (error: unknown) =>
    error instanceof DeepSeekTranslationError && error.accountBlocked && !error.message.includes("provider details"));
  fetchMock.mock.mockImplementation(async () =>
    Response.json({ choices: [{ finish_reason: "length", message: { content: '{"language":"en"}' } }] }));
  await assert.rejects(generate(article), /incomplete/i);
});

test("Ollama requests the required paragraph count and accepts terminal controls in its output", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "article-translator-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "ollama"), [
    "#!/bin/sh",
    '[ "$1" = show ] && exit 0',
    'case "$4" in *\'"minItems":1,"maxItems":1\'*) ;; *) exit 2;; esac',
    "cat >/dev/null",
    "printf '%s\\033[?25l%s\\033[?25h\\n' '{\"language\":\"en\",\"title\":\"调查' '结果\",\"paragraphs\":[\"团队展开调查。\"]}'",
  ].join("\n"), { mode: 0o700 });
  const originalPath = process.env.PATH;
  process.env.PATH = `${directory}:${originalPath}`;
  try {
    const { localArticleTranslator } = await import("../src/providers/ollama.ts");
    const generate = await localArticleTranslator("fixture", AbortSignal.timeout(15_000));
    assert.deepEqual(await generate({ title: "Survey results", paragraphs: ["The team conducted a survey."] }),
      { language: "en", title: "调查结果", paragraphs: ["团队展开调查。"] });
  } finally {
    process.env.PATH = originalPath;
  }
});
