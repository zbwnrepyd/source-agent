import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { unsupportedConfig } from "../connectors/config-keys.ts";
import type { SourceRow } from "../connectors/types.ts";
import { sourceInputSchema } from "../contracts/inputs.ts";
import { sourceContentKinds, type SourceContentKind, type WorkspaceSource } from "../contracts/workspace.ts";
import { sql } from "../db.ts";
import { getConnector } from "../engine/catalog.ts";
import type { Collector } from "../engine/collector.ts";
import { newArticleId } from "../lib/ids.ts";
import { loadArticleAvailability, registerWorkspaceArticles, type DirectoryArticleSource } from "./articles.ts";
import { publicCollectionError, publicLink } from "./public.ts";

const basePath = "/api/v1/workspace/sources";
const manifestSchema = z.array(sourceInputSchema.extend({
  meta: z.looseObject({ sourceKey: z.string().min(1), contentKind: z.enum(sourceContentKinds).optional() }),
}));
const manifestGroups = {
  "commercial-decisions.json": "商业决策",
  "commercial-decisions-expansion.json": "商业决策扩展",
  "founder-decisions.json": "创始人决策",
};
type ManifestSource = z.infer<typeof manifestSchema>[number] & { defaultGroup: string };

const sourceEditSchema = z.strictObject({
  description: z.string().trim().max(500).optional(),
  group: z.string().trim().max(80).optional(),
  intervalMinutes: z.number().int().min(1).max(525600).optional(),
});

interface DirectoryRow {
  id: string;
  name: string;
  kind: string;
  meta: Record<string, unknown>;
  interval_minutes: number;
  enabled: boolean;
  fail_count: number;
  last_run_at: Date | null;
  last_success_at: Date | null;
  last_error: string | null;
  next_fetch_at: Date | null;
  latest_published_at: Date | null;
  last_collection: WorkspaceSource["lastCollection"];
}

async function loadManifest() {
  const files = await Promise.all(Object.entries(manifestGroups).map(async ([file, defaultGroup]) => {
    const body = await readFile(new URL(`../../sources/${file}`, import.meta.url), "utf8");
    return manifestSchema.parse(JSON.parse(body)).map((source) => ({ ...source, defaultGroup }));
  }));
  const sources = new Map<string, ManifestSource>();
  for (const source of files.flat()) {
    if (sources.has(source.meta.sourceKey)) throw new Error("Duplicate source key in workspace manifests");
    sources.set(source.meta.sourceKey, source);
  }
  return sources;
}

function directoryMetadata(manifest?: ManifestSource, storedMeta?: Record<string, unknown>) {
  const meta = { ...manifest?.meta, ...storedMeta };
  const configuredKind = manifest?.meta.contentKind ?? meta.contentKind;
  // Older stored sources can still have only the original program label.
  const contentKind: SourceContentKind = configuredKind === "article" || configuredKind === "program"
    ? configuredKind
    : meta.material === "节目链接与简介" ? "program" : "article";
  return { meta, contentKind };
}

function directorySource(directoryKey: string, manifest?: ManifestSource, row?: DirectoryRow, availability?: Awaited<ReturnType<typeof loadArticleAvailability>>): WorkspaceSource {
  const { meta, contentKind } = directoryMetadata(manifest, row?.meta);
  const collectionSourceId = row?.id ?? null;
  const label = (value: unknown) => typeof value === "string" ? value : undefined;
  return {
    key: directoryKey,
    sourceId: collectionSourceId,
    name: row?.name ?? manifest!.name,
    kind: row?.kind ?? manifest!.kind,
    contentKind,
    description: label(meta.description) ?? "",
    material: label(meta.material) ?? (meta.evidenceRole === "first_person" ? "当事人自述" : ""),
    group: label(meta.group) ?? label(meta.category) ?? manifest?.defaultGroup ?? "手动添加",
    archive: meta.archive === true,
    homepage: publicLink(meta.homepage),
    sampleUrl: publicLink(meta.sampleUrl),
    intervalMinutes: row?.interval_minutes ?? manifest?.intervalMinutes ?? 60,
    enabled: row?.enabled ?? false,
    failCount: row?.fail_count ?? 0,
    lastRunAt: row?.last_run_at?.toISOString() ?? null,
    lastSuccessAt: row?.last_success_at?.toISOString() ?? null,
    lastError: row?.last_error ? publicCollectionError(row.last_error) : null,
    nextFetchAt: row?.next_fetch_at?.toISOString() ?? null,
    latestPublishedAt: row?.latest_published_at?.toISOString() ?? null,
    lastCollection: row?.last_collection ?? null,
    ...(availability && { hasArticles: contentKind === "article" &&
      (availability.sampled.has(directoryKey) || (collectionSourceId !== null && availability.stored.has(collectionSourceId))) }),
  };
}

function loadDirectoryRows(sourceId?: string) {
  return sql<DirectoryRow[]>`
    SELECT s.id, s.name, s.kind, s.meta, s.interval_minutes, s.enabled, s.fail_count, s.last_run_at,
      s.last_success_at, s.last_error, s.next_fetch_at, s.last_collection, latest.published_at AS latest_published_at
    FROM sources AS s
    LEFT JOIN LATERAL (
      SELECT published_at FROM items WHERE source_id = s.id AND published_at IS NOT NULL
      ORDER BY published_at DESC LIMIT 1
    ) AS latest ON true
    ${sourceId ? sql`WHERE s.id = ${sourceId}` : sql``}
    ORDER BY s.created_at, s.id`;
}

function sourceMatch(directoryKey: string, manifest: ManifestSource | undefined) {
  return manifest ? sql`meta->>'sourceKey' = ${directoryKey}` : sql`id = ${directoryKey}`;
}

export async function registerWorkspaceSources(app: FastifyInstance, collector: Collector): Promise<void> {
  const manifests = await loadManifest();
  const resolveDirectorySource = async (directoryKey: string): Promise<DirectoryArticleSource | null> => {
    const manifest = manifests.get(directoryKey);
    const [row] = await sql<{ id: string }[]>`
      SELECT id FROM sources WHERE ${sourceMatch(directoryKey, manifest)} ORDER BY created_at, id LIMIT 1`;
    const stored = row ? await collector.getSource(row.id) : null;
    const input = stored ?? manifest;
    if (!input) return null;
    const { meta, contentKind } = directoryMetadata(manifest, stored?.meta);
    return { directoryKey, contentKind, input: { ...input, meta } };
  };
  await app.register(async (instance) => {
    instance.setErrorHandler((error, request, reply) => {
      const status = typeof error === "object" && error !== null && "statusCode" in error ? error.statusCode : undefined;
      if (typeof status === "number" && status >= 400 && status < 500) {
        return reply.code(status).send({ error: "信源请求无效" });
      }
      const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      request.log.error({ code: typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : undefined }, "Workspace source request failed");
      return reply.code(500).send({ error: "信源请求失败" });
    });
    registerWorkspaceArticles(instance, basePath, collector, resolveDirectorySource);

    instance.get(basePath, async () => {
      const [rows, availability] = await Promise.all([loadDirectoryRows(), loadArticleAvailability()]);
      const linked = new Map<string, DirectoryRow>();
      const manual: WorkspaceSource[] = [];
      for (const row of rows) {
        const key = row.meta.sourceKey;
        if (typeof key === "string" && manifests.has(key) && !linked.has(key)) linked.set(key, row);
        else manual.push(directorySource(row.id, undefined, row, availability));
      }
      return [...Array.from(manifests, ([key, source]) => directorySource(key, source, linked.get(key), availability)), ...manual];
    });

    instance.post<{ Params: { key: string } }>(`${basePath}/:key/import`, async (request, reply) => {
      const { key } = request.params;
      const source = manifests.get(key);
      if (!source) return reply.code(404).send({ error: "信源不在目录中" });
      const imported = await sql.begin(async (tx) => {
        // Serialize imports of the same catalog entry without imposing uniqueness on older sources.
        await tx`SELECT pg_advisory_xact_lock(hashtextextended('source-agent:workspace-import:' || ${key}, 0))`;
        const [existing] = await tx<{ id: string }[]>`
          SELECT id FROM sources WHERE ${sourceMatch(key, source)} ORDER BY created_at, id LIMIT 1`;
        if (existing) return { sourceId: existing.id };
        if (!getConnector(source.kind) || unsupportedConfig(source.kind as SourceRow["kind"], source.config).length) {
          return null;
        }
        const id = newArticleId();
        await tx`INSERT INTO sources (id, name, kind, config, meta, tier, interval_minutes, enabled)
          VALUES (${id}, ${source.name}, ${source.kind}, ${tx.json(source.config as never)},
            ${tx.json(source.meta as never)}, ${source.tier ?? null}, ${source.intervalMinutes ?? 60}, false)`;
        return { sourceId: id };
      });
      return imported ?? reply.code(400).send({ error: "目录信源配置无效" });
    });

    instance.post<{ Params: { key: string } }>(`${basePath}/:key/preview`, async (request, reply) => {
      const { key } = request.params;
      const source = await resolveDirectorySource(key);
      if (!source) return reply.code(404).send({ error: "未找到信源" });
      const result = await collector.preview(source.input);
      return { ...result, warnings: result.warnings.map(publicCollectionError) };
    });

    instance.patch<{ Params: { key: string } }>(`${basePath}/:key`, async (request, reply) => {
      const edit = sourceEditSchema.safeParse(request.body);
      if (!edit.success) return reply.code(400).send({ error: "可编辑字段为说明、分组和采集间隔，间隔须为 1–525600 的整数分钟" });
      const { key } = request.params;
      const manifest = manifests.get(key);
      const { intervalMinutes, ...meta } = edit.data;
      const editedInterval = sql`${intervalMinutes ?? null}::integer`;
      const [changed] = await sql<{ id: string }[]>`
        UPDATE sources SET meta = meta || ${sql.json(meta)},
          interval_minutes = COALESCE(${editedInterval}, interval_minutes),
          next_fetch_at = CASE
            WHEN ${editedInterval} <> interval_minutes AND enabled AND fail_count = 0 AND last_error IS NULL
              AND last_success_at IS NOT NULL AND next_fetch_at IS NOT NULL
            THEN last_success_at + make_interval(mins => ${editedInterval})
            ELSE next_fetch_at END,
          updated_at = now()
        WHERE id = (SELECT id FROM sources WHERE ${sourceMatch(key, manifest)} ORDER BY created_at, id LIMIT 1)
        RETURNING id`;
      const [row] = changed ? await loadDirectoryRows(changed.id) : [];
      if (!row) return reply.code(404).send({ error: "请先添加此信源" });
      return directorySource(key, manifest, row);
    });
  });
}
