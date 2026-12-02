// HTTP 脊柱（门面层）。
//
// 只调用 Collector 门面接口，绝不直接碰数据库 / 读取器 / 状态机。
//
// 接线方式（由 lead 在 src/server.ts 负责，本文件不写 server.ts）：
//   import Fastify from "fastify";
//   const app = Fastify();
//   await registerApi(app, collector);
//   // 若想获得 Fastify 插件作用域隔离，也可封装成插件：
//   // await app.register(async (instance) => { await registerApi(instance, collector); });
//
// MCP 端点 /mcp 由 src/mcp/createMcpServer 返回的 McpServer 挂在
// StreamableHTTPServerTransport 上，与 HTTP 共用同一个 Fastify app（见 src/mcp/index.ts）。

import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { config } from "../config.ts";
import type { Collector } from "../engine/collector.ts";
import { sourceInputSchema, externalItemsSchema, listItemsQuerySchema } from "../contracts/inputs.ts";

// 把 zod 校验错误压缩成一条可读的错误信息（统一进 { error: string }）。
function describeZodError(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "invalid request body";
  const at = issue.path.length > 0 ? issue.path.join(".") : "body";
  return `${at}: ${issue.message}`;
}

// 可选 INGEST_TOKEN 鉴权：未配置 token 时放行；配置了则要求
// `Authorization: Bearer <token>` 或 `X-Ingest-Token: <token>` 命中。
function ingestTokenOk(req: FastifyRequest): boolean {
  const configured = config.ingestToken;
  if (configured === "") return true;
  const auth = req.headers.authorization;
  const bearer = auth?.startsWith("Bearer ") ? auth.slice("Bearer ".length) : undefined;
  const customHeader = req.headers["x-ingest-token"];
  const custom = typeof customHeader === "string" ? customHeader : undefined;
  return bearer === configured || custom === configured;
}

export async function registerApi(app: FastifyInstance, collector: Collector): Promise<void> {
  // 用插件作用域隔离：错误处理器只影响本文件注册的路由，不污染整个 app。
  await app.register(async (instance) => {
    // 保留引擎与 Fastify 解析器的 4xx；其他异常统一为 500。
    instance.setErrorHandler((err, req, reply) => {
      const code = typeof err === "object" && err !== null && "statusCode" in err ? err.statusCode : undefined;
      const status = typeof code === "number" && Number.isInteger(code) && code >= 400 && code < 500 ? code : 500;
      if (status === 500) req.log.error({ err }, "api route error");
      const message = err instanceof Error ? err.message : "internal server error";
      return reply.code(status).send({ error: message });
    });

    // GET /healthz
    instance.get("/healthz", async () => ({ ok: true }));

    // GET /api/v1/sources
    instance.get("/api/v1/sources", async () => collector.listSources());

    // POST /api/v1/sources（201）
    instance.post("/api/v1/sources", async (req, reply) => {
      const parsed = sourceInputSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: describeZodError(parsed.error) });
      }
      const record = await collector.upsertSource(parsed.data);
      return reply.code(201).send(record);
    });

    // POST /api/v1/sources/preview（试抓，不落库；静态路由先于 :id 注册）
    instance.post("/api/v1/sources/preview", async (req, reply) => {
      const parsed = sourceInputSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: describeZodError(parsed.error) });
      }
      return collector.preview(parsed.data);
    });

    // GET /api/v1/sources/:id（或 404）
    instance.get("/api/v1/sources/:id", async (req, reply) => {
      const { id } = req.params as { id: string };
      const record = await collector.getSource(id);
      if (!record) return reply.code(404).send({ error: "source not found" });
      return record;
    });

    // PUT /api/v1/sources/:id（强制以 URL 的 id 为更新目标）
    instance.put("/api/v1/sources/:id", async (req, reply) => {
      const { id } = req.params as { id: string };
      const parsed = sourceInputSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: describeZodError(parsed.error) });
      }
      return collector.upsertSource({ ...parsed.data, id });
    });

    // DELETE /api/v1/sources/:id（204）
    instance.delete("/api/v1/sources/:id", async (req, reply) => {
      const { id } = req.params as { id: string };
      try {
        await collector.deleteSource(id);
      } catch (error) {
        if (error instanceof Error && "code" in error && (error.code === "23503" || error.code === "23001")
          && "constraint_name" in error && error.constraint_name === "workspace_evidence_item_id_fkey") {
          return reply.code(409).send({ error: "该信源有已记录证据，无法删除" });
        }
        throw error;
      }
      return reply.code(204).send();
    });

    // POST /api/v1/sources/:id/collect
    instance.post("/api/v1/sources/:id/collect", async (req) => {
      const { id } = req.params as { id: string };
      return collector.collect(id);
    });

    // POST /api/v1/sources/:id/pause（204）
    instance.post("/api/v1/sources/:id/pause", async (req, reply) => {
      const { id } = req.params as { id: string };
      await collector.pauseSource(id);
      return reply.code(204).send();
    });

    // POST /api/v1/sources/:id/resume（204）
    instance.post("/api/v1/sources/:id/resume", async (req, reply) => {
      const { id } = req.params as { id: string };
      await collector.resumeSource(id);
      return reply.code(204).send();
    });

    // GET /api/v1/items?source_id=&q=&limit=&cursor=
    instance.get("/api/v1/items", async (req, reply) => {
      const q = req.query as Record<string, unknown>;
      const limit = typeof q.limit === "string" && q.limit.trim() !== "" ? Number(q.limit) : q.limit;
      const parsed = listItemsQuerySchema.safeParse({
        sourceId: q.source_id, limit, cursor: q.cursor, ...(q.q === undefined ? {} : { q: q.q }),
      });
      if (!parsed.success) {
        return reply.code(400).send({ error: describeZodError(parsed.error) });
      }
      return collector.listItems(parsed.data);
    });

    // GET /api/v1/health
    instance.get("/api/v1/health", async () => collector.health());

    // POST /api/ingest/items（推送边界）。
    // 上级 Agent 往本 Agent 条目库推数据：鉴权 → 校验外部条目数组 → 入库。
    instance.post("/api/ingest/items", async (req, reply) => {
      if (!ingestTokenOk(req)) {
        return reply.code(401).send({ error: "invalid or missing INGEST_TOKEN" });
      }
      const parsed = externalItemsSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: describeZodError(parsed.error) });
      }
      const result = await collector.ingestItems(parsed.data);
      return reply.code(201).send(result);
    });
  });
}
