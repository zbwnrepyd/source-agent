// Fastify 提供 HTTP / MCP，并运行进程内采集调度器。管理界面由 web/ 独立部署。
//
// 单进程、单端口：
//   GET  /healthz     → { ok: true }
//   /api/v1/*         → HTTP 脊柱（src/api/index.ts）
//   /api/ingest/items → 上级 Agent 推送条目边界（INGEST_TOKEN 鉴权）
//   /mcp              → MCP Streamable HTTP（src/mcp/index.ts，8 工具）
//
// 调度器是本进程内的一个 setInterval：周期性地挑出 enabled 且 next_fetch_at 到期的
// 信源依次 collect。不用 pg-boss / 独立 worker，采集规模可控时足够。

import Fastify from "fastify";
import path from "node:path";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createCollector } from "./engine/impl.ts";
import { registerApi } from "./api/index.ts";
import { createMcpServer } from "./mcp/index.ts";
import { config } from "./config.ts";
import { sql, closeDb } from "./db.ts";
import { shutdownSignal } from "./lib/shutdown.ts";
import { registerWorkspaceSources } from "./workspace/sources.ts";
import { registerWorkspaceEvidence } from "./workspace/evidence.ts";
import { runArticleTranslationWorker } from "./workspace/article-translation-worker.ts";

const SCHEDULER_INTERVAL_MS = Number(process.env["SCHEDULER_INTERVAL_MS"] ?? 30_000);

export async function buildApp(): Promise<ReturnType<typeof Fastify>> {
  const app = Fastify({ logger: true });
  const collector = createCollector();

  await registerApi(app, collector);

  await registerWorkspaceSources(app, collector);
  await registerWorkspaceEvidence(app);

  // 无会话模式：协议状态按请求隔离，业务状态仍与 HTTP API 共用 collector。
  app.all("/mcp", async (req, reply) => {
    // 无会话可终止，也不提供独立 SSE 推送流。
    if (req.method !== "POST") {
      return reply.code(405).header("allow", "POST").send({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method not allowed" },
        id: null,
      });
    }

    const mcpServer = createMcpServer(collector);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    reply.hijack();
    // 先注册再分发，避免漏掉同步结束的 202 / 错误响应；close 也覆盖客户端断开。
    reply.raw.once("close", () => {
      // server.close() 会关闭其 transport，无需重复关闭。
      void mcpServer.close().catch((error) => {
        app.log.error({ err: error }, "mcp cleanup error");
      });
    });
    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (error) {
      app.log.error({ err: error }, "mcp transport error");
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { "content-type": "application/json" });
        reply.raw.end(JSON.stringify({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        }));
      } else if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
    }
  });

  return app;
}

// in-process 调度器：挑出到期信源逐个采集。返回停止函数（clearInterval）。
function startScheduler(collector: ReturnType<typeof createCollector>): () => void {
  let running = false;
  const tick = async () => {
    if (running || shutdownSignal.signal.aborted) return;
    running = true;
    try {
      const due = await sql<{ id: string }[]>`
        SELECT id FROM sources
        WHERE enabled = true AND (next_fetch_at IS NULL OR next_fetch_at <= now())
        ORDER BY COALESCE(next_fetch_at, created_at) ASC`;
      for (const row of due) {
        if (shutdownSignal.signal.aborted) break;
        try {
          await collector.collect(row.id);
        } catch (error) {
          // collect 内部已捕获并落库失败状态；这里兜底防止单源异常中断整轮。
          console.error(`[scheduler] collect ${row.id} failed:`, error instanceof Error ? error.message : error);
        }
      }
    } catch (error) {
      console.error("[scheduler] tick failed:", error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), SCHEDULER_INTERVAL_MS);
  return () => clearInterval(timer);
}

async function main(): Promise<void> {
  const app = await buildApp();
  const collector = createCollector();
  const stopScheduler = startScheduler(collector);
  let translationTask: ReturnType<typeof runArticleTranslationWorker> | undefined;

  const shutdown = async () => {
    shutdownSignal.abort();
    stopScheduler();
    try { await app.close(); } catch { /* already closed */ }
    await translationTask?.catch(() => {});
    await closeDb();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());

  try {
    await app.listen({ host: config.apiHost, port: config.apiPort });
    const translationModel = process.env.ARTICLE_TRANSLATION_MODEL?.trim();
    if (translationModel) {
      const report = (error: unknown) => app.log.error({ err: error }, "article translation failed");
      translationTask = runArticleTranslationWorker(translationModel, shutdownSignal.signal, report);
      void translationTask.catch(report);
    }
    console.log(`source-agent listening on http://${config.apiHost}:${config.apiPort}`);
    console.log(`  http api: http://${config.apiHost}:${config.apiPort}/api/v1`);
    console.log(`  mcp: http://${config.apiHost}:${config.apiPort}/mcp`);
  } catch (error) {
    app.log.error({ err: error }, "failed to start");
    await closeDb();
    process.exit(1);
  }
}

// 直接以 tsx 运行（npm run start / dev）时启动；被 import 时（测试）不启动。
const isDirectRun = process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href;
if (isDirectRun) void main();

export { main };
