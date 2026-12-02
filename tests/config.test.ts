import { test } from "node:test";
import assert from "node:assert/strict";
import { unsupportedConfig } from "../src/connectors/config-keys.ts";

test("connector configuration rejects missing or invalid endpoints and queries", () => {
  for (const kind of ["rss", "web_list", "json_list", "x_search"] as const) {
    assert.ok(unsupportedConfig(kind, {}).length > 0, kind);
  }
  assert.ok(unsupportedConfig("rss", { feedUrl: 42 }).length > 0);
  assert.ok(unsupportedConfig("rss", { feedUrl: "file:///tmp/feed.xml" }).length > 0);
  assert.ok(unsupportedConfig("x_search", { query: "  " }).length > 0);
  assert.deepEqual(unsupportedConfig("rss", { feedUrl: "https://example.com/feed.xml" }), []);
  assert.deepEqual(unsupportedConfig("external", {}), []);
});

test("nested collection budgets and backfill limits cannot silently coerce invalid values", () => {
  const config = { feedUrl: "https://example.com/feed.xml" };
  for (const detail of ["invalid", [], { maxFetches: -1 }, { maxFetches: 1.5 }]) {
    assert.ok(unsupportedConfig("rss", { ...config, detail }).length > 0);
  }
  assert.ok(unsupportedConfig("rss", { ...config, _aihot: { initialBackfillLimit: 0 } }).length > 0);
  assert.ok(unsupportedConfig("rss", { ...config, _aihot: { initialBackfillMonths: -1 } }).length > 0);
  assert.deepEqual(unsupportedConfig("rss", { ...config, detail: { maxFetches: 0 } }), []);
});
