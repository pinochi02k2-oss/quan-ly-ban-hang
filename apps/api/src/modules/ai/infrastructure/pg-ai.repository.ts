import { Injectable } from "@nestjs/common";
import { z } from "zod";
import type { Tx } from "../../../shared/application/transaction";
import {
  execute,
  queryMany,
  queryOne,
} from "../../../shared/infrastructure/db/sql";
import {
  AiRepository,
  type AiReviewRow,
  type RequestOutcome,
} from "../application/ports";
import type { TaskName } from "../domain/tasks";

const reviewRow: z.ZodType<AiReviewRow> = z.object({
  id: z.string(),
  requestId: z.string(),
  task: z.string(),
  subjectType: z.string(),
  subjectId: z.string(),
  proposal: z.unknown(),
  confidence: z.coerce.number().nullable(),
  reason: z.enum(["LOW_CONFIDENCE", "INVALID_OUTPUT"]),
  status: z.enum(["OPEN", "ACCEPTED", "REJECTED"]),
  decidedBy: z.string().nullable(),
  decidedAt: z.date().nullable(),
  note: z.string().nullable(),
  createdAt: z.date(),
});
const SELECT = `SELECT id, request_id AS "requestId", task, subject_type AS "subjectType", subject_id AS "subjectId", proposal, confidence::float8 AS confidence, reason, status,
  decided_by AS "decidedBy", decided_at AS "decidedAt", note, created_at AS "createdAt" FROM ai_review_items`;

@Injectable()
export class PgAiRepository extends AiRepository {
  async insertRequest(
    tx: Tx,
    r: {
      tenantId: string;
      task: TaskName;
      provider: string;
      model: string | null;
      promptVersion: string;
      inputSha256: string;
      outputSha256: string | null;
      piiMasked: number;
      confidence: number | null;
      outcome: RequestOutcome;
      latencyMs: number | null;
      inputTokens: number | null;
      outputTokens: number | null;
      subjectType: string;
      subjectId: string;
      isSimulated: boolean;
    },
  ): Promise<string> {
    const row = await queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO ai_requests (tenant_id, task, provider, model, prompt_version, input_sha256, output_sha256, pii_masked, confidence, outcome, latency_ms, input_tokens, output_tokens, subject_type, subject_id, is_simulated)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
      [
        r.tenantId,
        r.task,
        r.provider,
        r.model,
        r.promptVersion,
        r.inputSha256,
        r.outputSha256,
        r.piiMasked,
        r.confidence,
        r.outcome,
        r.latencyMs,
        r.inputTokens,
        r.outputTokens,
        r.subjectType,
        r.subjectId,
        r.isSimulated,
      ],
    );
    if (!row) throw new Error("ai request insert returned no id");
    return row.id;
  }

  async insertReview(
    tx: Tx,
    r: {
      tenantId: string;
      requestId: string;
      task: TaskName;
      subjectType: string;
      subjectId: string;
      proposal: unknown;
      confidence: number | null;
      reason: AiReviewRow["reason"];
    },
  ): Promise<string> {
    const row = await queryOne(
      tx,
      z.object({ id: z.string() }),
      "INSERT INTO ai_review_items (tenant_id, request_id, task, subject_type, subject_id, proposal, confidence, reason) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8) RETURNING id",
      [
        r.tenantId,
        r.requestId,
        r.task,
        r.subjectType,
        r.subjectId,
        r.proposal === null ? null : JSON.stringify(r.proposal),
        r.confidence,
        r.reason,
      ],
    );
    if (!row) throw new Error("ai review insert returned no id");
    return row.id;
  }

  listReviews(
    tx: Tx,
    p: { status: AiReviewRow["status"] | null; limit: number },
  ): Promise<AiReviewRow[]> {
    return queryMany(
      tx,
      reviewRow,
      `${SELECT} WHERE ($1::text IS NULL OR status = $1) ORDER BY created_at DESC, id LIMIT $2`,
      [p.status, p.limit],
    );
  }

  getReview(
    tx: Tx,
    id: string,
    lock = false,
  ): Promise<AiReviewRow | undefined> {
    return queryOne(
      tx,
      reviewRow,
      `${SELECT} WHERE id = $1${lock ? " FOR UPDATE" : ""}`,
      [id],
    );
  }

  async decideReview(
    tx: Tx,
    id: string,
    p: { status: "ACCEPTED" | "REJECTED"; by: string; note: string | null },
  ): Promise<void> {
    await execute(
      tx,
      "UPDATE ai_review_items SET status = $2, decided_by = $3, decided_at = now(), note = $4 WHERE id = $1 AND status = 'OPEN'",
      [id, p.status, p.by, p.note],
    );
  }
}
