import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import Fastify from "fastify";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerApi } from "../src/api/index.ts";
import { config } from "../src/config.ts";
import type { SourceRecord } from "../src/contracts/connector.ts";
import type { Collector } from "../src/engine/collector.ts";
import { createMcpServer } from "../src/mcp/index.ts";

const sourceInput = { name: "test source", kind: "external", config: {} };
const source: SourceRecord = {
  ...sourceInput, id: "source-id", meta: {}, tier: null, intervalMinutes: 60, enabled: true,
  cursor: null, failCount: 0, lastRunAt: null, lastSuccessAt: null, lastError: null,
};

function stubCollector(overrides: Partial<Collector> = {}): Collector {
  return {
    listSources: async () => [],
    getSource: async () => null,
    upsertSource: async (input) => ({ ...source, ...input, meta: input.meta ?? {} }),
    deleteSource: async () => {},
    pauseSource: async () => {},
    resumeSource: async () => {},
    preview: async () => ({ candidates: [], warnings: [] }),
    collect: async (sourceId) => ({ sourceId, startedAt: "", finishedAt: "", found: 0, admitted: 0, created: 0, duplicated: 0, error: null }),
    listItems: async () => ({ items: [], nextCursor: null }),
    health: async () => [],
    ingestItems: async (items) => ({ accepted: items.length, duplicated: 0, itemIds: [] }),
    ...overrides,
  };
}

async function api(t: TestContext, overrides: Partial<Collector> = {}) {
  const app = Fastify();
  t.after(() => app.close());
  await registerApi(app, stubCollector(overrides));
  return app;
}

async function mcp(t: TestContext, overrides: Partial<Collector> = {}) {
  const server = createMcpServer(stubCollector(overrides));
  const client = new Client({ name: "input-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

const ingestHeaders = config.ingestToken ? { "x-ingest-token": config.ingestToken } : {};

test("HTTP rejects empty source fields before create, update or preview calls the collector", async (t) => {
  let calls = 0;
  const app = await api(t, {
    upsertSource: async () => { calls++; return source; },
    preview: async () => { calls++; return { candidates: [], warnings: [] }; },
  });
  for (const payload of [
    { ...sourceInput, name: "" }, { ...sourceInput, name: " \t" },
    { ...sourceInput, kind: " " }, { ...sourceInput, id: "" },
  ]) {
    for (const route of [
      { method: "POST", url: "/api/v1/sources" },
      { method: "PUT", url: "/api/v1/sources/source-id" },
      { method: "POST", url: "/api/v1/sources/preview" },
    ] as const) {
      const response = await app.inject({ ...route, payload });
      assert.equal(response.statusCode, 400, `${route.url}: ${response.body}`);
    }
  }
  assert.equal(calls, 0);
});

test("HTTP ingest rejects empty source ids, non-HTTP URLs and invalid publication dates", async (t) => {
  let calls = 0;
  const app = await api(t, { ingestItems: async () => { calls++; return { accepted: 0, duplicated: 0, itemIds: [] }; } });
  const valid = { sourceId: "source-id", url: "https://example.com/article" };
  const invalid = [
    { ...valid, sourceId: " " },
    ...["", "not-a-url", "file:///etc/passwd", "mailto:user@example.com"].map((url) => ({ ...valid, url })),
    ...["", "not-a-date", "2026-02-30T00:00:00Z", "2026-11-19", "2026-11-19T00:00:00", "0000-01-01T00:00:00Z", "2026-11-19T00:00:00+23:00"].map((publishedAt) => ({ ...valid, publishedAt })),
  ];
  for (const item of invalid) {
    const response = await app.inject({ method: "POST", url: "/api/ingest/items", headers: ingestHeaders, payload: [item] });
    assert.equal(response.statusCode, 400, JSON.stringify(item));
  }
  assert.equal(calls, 0);
});

test("HTTP ingest accepts HTTP(S) URLs and ISO dates with a timezone offset", async (t) => {
  const received: Parameters<Collector["ingestItems"]>[0][] = [];
  const app = await api(t, { ingestItems: async (items) => { received.push(items); return { accepted: items.length, duplicated: 0, itemIds: [] }; } });
  const items = [
    { sourceId: "source-id", url: "https://example.com/a", publishedAt: "2026-11-19T08:00:00+08:00" },
    { sourceId: "source-id", url: "http://example.com/b", publishedAt: "2026-11-19T00:00:00.000Z" },
  ];
  const response = await app.inject({ method: "POST", url: "/api/ingest/items", headers: ingestHeaders, payload: items });
  assert.equal(response.statusCode, 201, response.body);
  assert.deepEqual(received, [items]);
});

test("HTTP item query rejects invalid limits, source ids and cursor components", async (t) => {
  let calls = 0;
  const app = await api(t, { listItems: async () => { calls++; return { items: [], nextCursor: null }; } });
  const queries = [
    ...["", " ", "0", "-1", "1.5", "201", "NaN", "Infinity"].map((limit) => new URLSearchParams({ limit })),
    new URLSearchParams({ source_id: " " }),
    ...["", "garbage", "not-a-date|id", "2026-02-30T00:00:00Z|id", "2026-11-19T00:00:00.000Z|", "2026-11-19T00:00:00.000Z|id|extra", "0000-01-01T00:00:00Z|id", "2026-11-19T00:00:00+23:00|id"].map((cursor) => new URLSearchParams({ cursor })),
  ];
  for (const query of queries) {
    const response = await app.inject({ method: "GET", url: `/api/v1/items?${query}` });
    assert.equal(response.statusCode, 400, query.toString());
  }
  assert.equal(calls, 0);
});

test("HTTP item query preserves the cursor protocol and maps source_id and numeric limit", async (t) => {
  const queries: Parameters<Collector["listItems"]>[0][] = [];
  const app = await api(t, { listItems: async (query) => { queries.push(query); return { items: [], nextCursor: null }; } });
  const cursor = "2026-11-19T00:00:00.000Z|item-id";
  const query = new URLSearchParams({ source_id: "source-id", limit: "200", cursor });
  const response = await app.inject({ method: "GET", url: `/api/v1/items?${query}` });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(queries, [{ sourceId: "source-id", limit: 200, cursor }]);
});

test("HTTP preserves collector 4xx errors and treats other failures as 500", async (t) => {
  const errors = [
    Object.assign(new Error("bad configuration"), { statusCode: 400 }),
    Object.assign(new Error("source missing"), { statusCode: 404 }),
    Object.assign(new Error("conflict"), { statusCode: 409 }),
    Object.assign(new Error("bad upstream response"), { statusCode: 502 }),
    Object.assign(new Error("invalid error status"), { statusCode: 200 }),
    new Error("database unavailable"),
  ];
  const app = await api(t, { listSources: async () => { throw errors.shift(); } });
  for (const status of [400, 404, 409, 500, 500, 500]) {
    const response = await app.inject({ method: "GET", url: "/api/v1/sources" });
    assert.equal(response.statusCode, status, response.body);
    assert.equal(typeof response.json().error, "string");
  }
});

test("HTTP malformed JSON remains a client error", async (t) => {
  const app = await api(t);
  const response = await app.inject({ method: "POST", url: "/api/v1/sources", headers: { "content-type": "application/json" }, payload: "{" });
  assert.equal(response.statusCode, 400, response.body);
});

test("MCP source upsert and preview reject the same empty input fields as HTTP", async (t) => {
  let calls = 0;
  const client = await mcp(t, {
    upsertSource: async () => { calls++; return source; },
    preview: async () => { calls++; return { candidates: [], warnings: [] }; },
  });
  for (const name of ["source_upsert", "source_preview"]) {
    for (const args of [{ ...sourceInput, name: " " }, { ...sourceInput, kind: "" }, { ...sourceInput, id: "" }]) {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError, true, `${name}: ${JSON.stringify(args)}`);
    }
  }
  assert.equal(calls, 0);
});

test("MCP query rejects oversized pages and malformed cursors before calling the collector", async (t) => {
  let calls = 0;
  const client = await mcp(t, { listItems: async () => { calls++; return { items: [], nextCursor: null }; } });
  for (const args of [{ limit: 201 }, { sourceId: " " }, { cursor: "not-a-date|id" }, { cursor: "0000-01-01T00:00:00Z|id" }, { cursor: "2026-11-19T00:00:00+23:00|id" }]) {
    const result = await client.callTool({ name: "ingest_items", arguments: args });
    assert.equal(result.isError, true, JSON.stringify(args));
  }
  assert.equal(calls, 0);
});

test("MCP reports collection errors as tool errors rather than successful empty collections", async (t) => {
  const client = await mcp(t, {
    collect: async (sourceId) => ({
      sourceId, startedAt: "", finishedAt: "", found: 0, admitted: 0, created: 0, duplicated: 0,
      error: "mp_account is not implemented",
    }),
  });
  const result = await client.callTool({ name: "source_collect", arguments: { sourceId: "source-id" } });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /not implemented/);
});
