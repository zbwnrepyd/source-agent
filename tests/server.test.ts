import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { buildApp } from "../src/server.ts";

const headers = { accept: "application/json, text/event-stream" };
const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "server-test", version: "1.0.0" },
  },
};

function message(body: string): { id: number; result?: { tools?: { name: string }[] }; error?: unknown } {
  const data = body.split("\n").find((line) => line.startsWith("data: "));
  return JSON.parse(data ? data.slice(6) : body);
}

test("API health responds without a database and leaves page delivery to the frontend", async (t) => {
  const app = await buildApp();
  app.log.level = "silent";
  t.after(() => app.close());

  const health = await app.inject({ method: "GET", url: "/healthz" });
  assert.equal(health.statusCode, 200);
  assert.deepEqual(health.json(), { ok: true });
  const root = await app.inject({ method: "GET", url: "/" });
  assert.equal(root.statusCode, 404);
});

test("MCP accepts consecutive initialize and tools/list requests", async (t) => {
  const app = await buildApp();
  app.log.level = "silent";
  t.after(() => app.close());

  for (const payload of [initialize, initialize, { jsonrpc: "2.0", id: 2, method: "tools/list" }]) {
    const response = await app.inject({ method: "POST", url: "/mcp", headers, payload });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(message(response.body).id, payload.id);
    assert.equal(message(response.body).error, undefined);
    assert.equal(response.headers["mcp-session-id"], undefined);
    if (payload.method === "tools/list") {
      assert.ok(message(response.body).result?.tools?.some((tool) => tool.name === "source_collect"));
    }
  }
});

test("two real SDK clients can initialize and list tools concurrently with overlapping request ids", async (t) => {
  const app = await buildApp();
  app.log.level = "silent";
  t.after(() => app.close());
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const clients = ["one", "two"].map((name) => new Client({ name, version: "1.0.0" }));
  t.after(async () => { await Promise.all(clients.map((client) => client.close())); });

  await Promise.all(clients.map(async (client) => {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", address)));
    const { tools } = await client.listTools();
    assert.ok(tools.some((tool) => tool.name === "source_collect"));
  }));
});

test("invalid MCP protocol requests do not poison later requests", async (t) => {
  const app = await buildApp();
  app.log.level = "silent";
  t.after(() => app.close());

  const invalid = await app.inject({ method: "POST", url: "/mcp", headers, payload: { wrong: true } });
  assert.equal(invalid.statusCode, 400, invalid.body);
  const missingAccept = await app.inject({ method: "POST", url: "/mcp", payload: initialize });
  assert.equal(missingAccept.statusCode, 406, missingAccept.body);
  const valid = await app.inject({ method: "POST", url: "/mcp", headers, payload: initialize });
  assert.equal(valid.statusCode, 200, valid.body);
  assert.equal(message(valid.body).error, undefined);
});

test("stateless MCP rejects GET and DELETE without opening streams or sessions", async (t) => {
  const app = await buildApp();
  app.log.level = "silent";
  t.after(() => app.close());

  for (const method of ["GET", "DELETE"] as const) {
    const response = await app.inject({ method, url: "/mcp", headers });
    assert.equal(response.statusCode, 405, response.body);
    assert.equal(response.headers.allow, "POST");
    assert.equal(response.json().jsonrpc, "2.0");
  }
});

test("every completed MCP response closes its server and transport once, including notifications and errors", async (t) => {
  const closeServer = t.mock.method(McpServer.prototype, "close");
  const closeTransport = t.mock.method(StreamableHTTPServerTransport.prototype, "close");
  const app = await buildApp();
  app.log.level = "silent";
  t.after(() => app.close());

  const requests = [
    { payload: initialize, status: 200 },
    { payload: { jsonrpc: "2.0", method: "notifications/initialized" }, status: 202 },
    { payload: { invalid: true }, status: 400 },
  ];
  for (const [index, { payload, status }] of requests.entries()) {
    const response = await app.inject({ method: "POST", url: "/mcp", headers, payload });
    assert.equal(response.statusCode, status, response.body);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(closeServer.mock.callCount(), index + 1);
    assert.equal(closeTransport.mock.callCount(), index + 1);
  }
});
