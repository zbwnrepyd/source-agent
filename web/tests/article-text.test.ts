import assert from "node:assert/strict";
import test from "node:test";
import { articlePreview } from "../src/article-text.ts";

test("shows short article text unchanged and preserves paragraph breaks", () => {
  const text = "第一段。\n\n第二段里的代码示例 <div>正文</div>。";
  assert.deepEqual(articlePreview(text), { text, truncated: false });
});

test("truncates at 220 characters without splitting a supplementary character", () => {
  const opening = "文".repeat(219) + "𠮷";
  assert.deepEqual(articlePreview(`${opening}本文后续。`), { text: `${opening}…`, truncated: true });
  assert.deepEqual(articlePreview(opening), { text: opening, truncated: false });
});
