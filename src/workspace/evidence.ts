import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { decisionTopics, evidenceRoles } from "../contracts/workspace.ts";
import type { DecisionCase, DecisionInput, EvidenceNote, EvidenceRole } from "../contracts/workspace.ts";
import { sql } from "../db.ts";
import { newArticleId } from "../lib/ids.ts";
import { identityKeyForUrl } from "../lib/url.ts";

const textField = z.string().trim().refine((value) => !value.includes("\0"), "不能包含空字符");
const requiredText = z.string().trim().min(1, "必填").pipe(textField);
const optionalText = textField.default("");
const isoDate = z.iso.date();
const evidenceQuery = z.object({ item_id: requiredText.optional() });
const idParams = z.object({ id: requiredText });
const evidenceBody = z.object({
  itemId: requiredText,
  topic: z.enum(decisionTopics),
  role: z.enum(Object.keys(evidenceRoles) as EvidenceRole[]),
  speaker: optionalText,
  locator: optionalText,
  excerpt: requiredText,
  claim: requiredText,
});
const decisionBody = z.object({
  title: requiredText,
  person: optionalText,
  company: optionalText,
  decidedAt: z.string().trim().nullable().default(null).transform((value) => value || null)
    .refine((value) => value === null || (!value.startsWith("0000-") && isoDate.safeParse(value).success), "请填写有效的 YYYY-MM-DD 日期"),
  situation: optionalText,
  choice: requiredText,
  outcome: optionalText,
  evidenceIds: z.array(requiredText).min(2, "请关联至少两条不同素材的证据")
    .refine((ids) => new Set(ids).size === ids.length, "证据不能重复"),
});

class WorkspaceRequestError extends Error {
  readonly statusCode: 400 | 404 | 409;

  constructor(statusCode: 400 | 404 | 409, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = issue?.path.join(".");
  throw new WorkspaceRequestError(400, field ? `${field}：${issue.message}` : "请求格式有误");
}

type WithDates<T> = Omit<T, "createdAt" | "updatedAt"> & { createdAt: Date; updatedAt: Date };
type EvidenceMaterialRow = Pick<EvidenceNote, "itemId" | "itemUrl"> & { storedIdentityKey: string };
type EvidenceRow = WithDates<Omit<EvidenceNote, "itemIdentityKey">> & EvidenceMaterialRow;
type DecisionRow = WithDates<DecisionCase>;

function formatDates<T extends { createdAt: Date; updatedAt: Date }>({ createdAt, updatedAt, ...fields }: T) {
  return { ...fields, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString() };
}

function itemIdentityKey({ itemId, itemUrl, storedIdentityKey }: EvidenceMaterialRow): string {
  // The collector explicitly preserves fragments for sources whose sections are separate materials.
  if (storedIdentityKey.includes("#") && storedIdentityKey === identityKeyForUrl(itemUrl, { keepFragment: true })) {
    return storedIdentityKey;
  }
  return identityKeyForUrl(itemUrl) ?? `item:${itemId}`;
}

function formatNote(row: EvidenceRow): EvidenceNote {
  const { storedIdentityKey: _storedIdentityKey, ...note } = row;
  return { ...formatDates(note), itemIdentityKey: itemIdentityKey(row) };
}

const noteMaterialColumns = sql`
  note.item_id AS "itemId", item.url AS "itemUrl", item.identity_key AS "storedIdentityKey"
`;

const noteColumns = sql`
  note.id, ${noteMaterialColumns}, item.source_id AS "sourceId", item.title AS "itemTitle",
  note.topic, note.role, note.speaker, note.locator, note.excerpt, note.claim,
  note.created_at AS "createdAt", note.updated_at AS "updatedAt"
`;

const decisionColumns = sql`
  id, title, person, company, to_char(decided_at, 'YYYY-MM-DD') AS "decidedAt",
  situation, choice, outcome, created_at AS "createdAt", updated_at AS "updatedAt"
`;

async function saveDecision(input: DecisionInput, id?: string): Promise<DecisionCase> {
  const { evidenceIds, decidedAt, ...details } = input;
  const fields = { ...details, decided_at: decidedAt };
  return sql.begin(async (tx) => {
    const [decision] = id === undefined
      ? await tx<Omit<DecisionRow, "evidenceIds">[]>`
          INSERT INTO workspace_decisions ${tx({ id: newArticleId(), ...fields })} RETURNING ${decisionColumns}
        `
      : await tx<Omit<DecisionRow, "evidenceIds">[]>`
          UPDATE workspace_decisions SET ${tx(fields)}, updated_at = clock_timestamp()
          WHERE id = ${id} RETURNING ${decisionColumns}
        `;
    if (!decision) throw new WorkspaceRequestError(404, "未找到决策案例");

    const notes = await tx<EvidenceMaterialRow[]>`
      SELECT ${noteMaterialColumns} FROM workspace_evidence AS note JOIN items AS item ON item.id = note.item_id
      WHERE note.id IN ${tx(evidenceIds)} ORDER BY note.id FOR KEY SHARE OF note
    `;
    if (notes.length !== evidenceIds.length) throw new WorkspaceRequestError(400, "部分证据不存在，请重新选择");
    if (new Set(notes.map(itemIdentityKey)).size < 2) {
      throw new WorkspaceRequestError(400, "请关联至少两条不同素材的证据");
    }

    if (id !== undefined) await tx`DELETE FROM workspace_decision_evidence WHERE decision_id = ${id}`;
    await tx`INSERT INTO workspace_decision_evidence ${tx(evidenceIds.map((evidenceId, position) => ({
      decision_id: decision.id, evidence_id: evidenceId, position,
    })))}`;
    return formatDates({ ...decision, evidenceIds });
  });
}

export async function registerWorkspaceEvidence(app: FastifyInstance): Promise<void> {
  await app.register(async (instance) => {
    instance.setErrorHandler((error, request, reply) => {
      if (error instanceof WorkspaceRequestError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      if (error instanceof sql.PostgresError && (error.code === "23503" || error.code === "23001")) {
        if (error.constraint_name === "workspace_evidence_item_id_fkey") {
          return reply.code(400).send({ error: "素材不存在，请重新选择" });
        }
        if (error.constraint_name === "workspace_decision_evidence_evidence_id_fkey") {
          return reply.code(409).send({ error: "该证据已关联决策案例，请先移除关联" });
        }
      }
      const status = typeof error === "object" && error !== null && "statusCode" in error ? error.statusCode : undefined;
      if (typeof status === "number" && status >= 400 && status < 500) {
        return reply.code(status).send({ error: "请求格式有误" });
      }
      request.log.error({ code: error instanceof sql.PostgresError ? error.code : undefined }, "workspace evidence route failed");
      return reply.code(500).send({ error: "证据或决策操作失败，请重试" });
    });

    instance.get("/api/v1/workspace/evidence", async (request) => {
      const { item_id: itemId } = parse(evidenceQuery, request.query);
      const notes = await sql<EvidenceRow[]>`
        SELECT ${noteColumns} FROM workspace_evidence AS note JOIN items AS item ON item.id = note.item_id
        ${itemId === undefined ? sql`` : sql`WHERE note.item_id = ${itemId}`}
        ORDER BY note.updated_at DESC, note.id
      `;
      return notes.map(formatNote);
    });

    instance.post("/api/v1/workspace/evidence", async (request, reply) => {
      const { itemId, ...fields } = parse(evidenceBody, request.body);
      const [note] = await sql<EvidenceRow[]>`
        WITH note AS (INSERT INTO workspace_evidence ${sql({ id: newArticleId(), item_id: itemId, ...fields })} RETURNING *)
        SELECT ${noteColumns} FROM note JOIN items AS item ON item.id = note.item_id
      `;
      return reply.code(201).send(formatNote(note));
    });

    instance.put("/api/v1/workspace/evidence/:id", async (request) => {
      const { id } = parse(idParams, request.params);
      const { itemId, ...fields } = parse(evidenceBody, request.body);
      const [note] = await sql<EvidenceRow[]>`
        WITH note AS (
          UPDATE workspace_evidence SET ${sql(fields)}, updated_at = clock_timestamp()
          WHERE id = ${id} AND item_id = ${itemId} RETURNING *
        )
        SELECT ${noteColumns} FROM note JOIN items AS item ON item.id = note.item_id
      `;
      if (note) return formatNote(note);

      const [existing] = await sql`SELECT 1 FROM workspace_evidence WHERE id = ${id}`;
      if (existing) throw new WorkspaceRequestError(409, "不能更换证据对应的素材");
      throw new WorkspaceRequestError(404, "未找到证据");
    });

    instance.delete("/api/v1/workspace/evidence/:id", async (request, reply) => {
      const { id } = parse(idParams, request.params);
      await sql`DELETE FROM workspace_evidence WHERE id = ${id}`;
      return reply.code(204).send();
    });

    instance.get("/api/v1/workspace/decisions", async () => {
      const decisions = await sql<DecisionRow[]>`
        SELECT ${decisionColumns}, ARRAY(
          SELECT evidence_id FROM workspace_decision_evidence WHERE decision_id = decision.id ORDER BY position
        ) AS "evidenceIds"
        FROM workspace_decisions AS decision ORDER BY updated_at DESC, id
      `;
      return decisions.map(formatDates);
    });

    instance.post("/api/v1/workspace/decisions", async (request, reply) => {
      const decision = await saveDecision(parse(decisionBody, request.body));
      return reply.code(201).send(decision);
    });

    instance.put("/api/v1/workspace/decisions/:id", async (request) => {
      const { id } = parse(idParams, request.params);
      return saveDecision(parse(decisionBody, request.body), id);
    });
  });
}
