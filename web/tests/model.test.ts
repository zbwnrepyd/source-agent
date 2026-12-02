import assert from "node:assert/strict";
import test from "node:test";
import { distinctMaterials, intervalLabel, materialFidelity, sourceLabels, sourceState } from "../src/model.ts";

test("collection intervals use the most readable exact unit", () => {
  assert.equal(intervalLabel(90), "90 分钟");
  assert.equal(intervalLabel(360), "6 小时");
  assert.equal(intervalLabel(1440), "1 天");
  assert.equal(intervalLabel(10080), "7 天");
});

test("source statuses describe availability or the automatic collection setting", () => {
  assert.equal(sourceLabels[sourceState({ sourceId: null, kind: "rss", enabled: false })], "可添加");
  assert.equal(sourceLabels[sourceState({ sourceId: "one", kind: "rss", enabled: false })], "自动采集已关闭");
  assert.equal(sourceLabels[sourceState({ sourceId: "one", kind: "rss", enabled: true })], "自动采集已开启");
  assert.equal(sourceLabels[sourceState({ sourceId: "two", kind: "external", enabled: false })], "外部推送");
});

test("a failed collection leaves the automatic collection setting visible", () => {
  const source = { sourceId: "one", kind: "rss" as const, enabled: true, lastError: "an error" };
  assert.equal(sourceState(source), "active");
});

test("multiple evidence notes from one material count as one material", () => {
  const notes = [
    { id: "a", itemId: "first", itemIdentityKey: "article-one" },
    { id: "b", itemId: "first", itemIdentityKey: "article-one" },
    { id: "c", itemId: "second", itemIdentityKey: "article-two" },
  ];
  assert.equal(distinctMaterials(notes, ["a", "b"]), 1);
  assert.equal(distinctMaterials(notes, ["a", "b", "c", "missing"]), 2);
});

test("the same original collected by two sources counts as one material", () => {
  const notes = [
    { id: "a", itemId: "source-one-item", itemIdentityKey: "shared-article" },
    { id: "b", itemId: "source-two-item", itemIdentityKey: "shared-article" },
  ];
  assert.equal(distinctMaterials(notes, ["a", "b"]), 1);
});

test("material fidelity prefers the available body, then summary, then link", () => {
  assert.equal(materialFidelity({ body: "全文", summary: "摘要" }), "body");
  assert.equal(materialFidelity({ body: "  ", summary: "摘要" }), "summary");
  assert.equal(materialFidelity({ body: null, summary: null }), "link");
});
