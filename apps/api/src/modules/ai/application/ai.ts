import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import type { AuthContext } from "../../../shared/domain/auth-context";
import { conflict, notFound } from "../../../shared/application/errors";
import {
  TransactionRunner,
  type Tx,
} from "../../../shared/application/transaction";
import { Outbox } from "../../outbox/application/outbox.port";
import { PolicyReader } from "../../policies/application/policies";
import { decide, maskPii } from "../domain/guardrails";
import {
  renderPrompt,
  TASKS,
  type MessageDraft,
  type OrderIntent,
  type TaskName,
} from "../domain/tasks";
import {
  AiProviders,
  AiRepository,
  type AiReviewRow,
  type RequestOutcome,
} from "./ports";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export type Proposal<T> =
  | {
      outcome: "AUTO_ACCEPTED";
      output: T;
      confidence: number;
      requestId: string;
    }
  | {
      outcome: "REVIEW";
      output: T;
      confidence: number;
      requestId: string;
      reviewId: string;
    }
  | { outcome: "INVALID_OUTPUT"; requestId: string; reviewId: string }
  | { outcome: "REJECTED" | "NO_PROVIDER" | "ERROR"; requestId: string };

/**
 * Asks the AI for a proposal (ADR-009). The input is PII-masked first; the output must match the task
 * schema; the shop's thresholds decide between auto-accept, human review and rejection. Every call is
 * logged (hashes only). This service returns proposals — applying one is the caller's job, through its
 * own use case, permission checks and audit. It cannot reach payments, orders, approvals, shipping or
 * the audit log (architecture rule `ai-proposes-only`).
 */
@Injectable()
export class ProposeWithAi {
  constructor(
    private readonly providers: AiProviders,
    private readonly repo: AiRepository,
    private readonly policies: PolicyReader,
  ) {}

  /** Runs inside the caller's transaction so the log and any review item commit with the caller's work. */
  async extractOrderIntent(
    t: Tx,
    actor: { tenantId: string },
    p: {
      comment: string;
      knownNames: string[];
      subject: { type: string; id: string };
    },
  ): Promise<Proposal<OrderIntent>> {
    return this.run(t, actor, "extractOrderIntent", p) as Promise<
      Proposal<OrderIntent>
    >;
  }

  /**
   * Rewords a message template (9.3). The input is the template body with its {{variables}} — no customer
   * data — and the result is only ever a draft that a person sends.
   */
  async draftMessage(
    t: Tx,
    actor: { tenantId: string },
    p: { templateBody: string; subject: { type: string; id: string } },
  ): Promise<Proposal<MessageDraft>> {
    return this.run(t, actor, "draftMessage", {
      comment: p.templateBody,
      knownNames: [],
      subject: p.subject,
    }) as Promise<Proposal<MessageDraft>>;
  }

  private async run(
    t: Tx,
    actor: { tenantId: string },
    task: TaskName,
    p: {
      comment: string;
      knownNames: string[];
      subject: { type: string; id: string };
    },
  ): Promise<Proposal<unknown>> {
    const spec = TASKS[task];
    const masked = maskPii(p.comment, { names: p.knownNames });
    const prompt = renderPrompt(task, { text: masked.text });
    const base = {
      tenantId: actor.tenantId,
      task,
      promptVersion: spec.promptVersion,
      inputSha256: sha256(prompt),
      piiMasked: masked.masked,
      subjectType: p.subject.type,
      subjectId: p.subject.id,
    };
    const provider = this.providers.current();
    const log = (r: {
      provider: string;
      model: string | null;
      outputSha256: string | null;
      confidence: number | null;
      outcome: RequestOutcome;
      latencyMs: number | null;
      inputTokens: number | null;
      outputTokens: number | null;
      isSimulated: boolean;
    }) => this.repo.insertRequest(t, { ...base, ...r });
    if (!provider) {
      const requestId = await log({
        provider: "none",
        model: null,
        outputSha256: null,
        confidence: null,
        outcome: "NO_PROVIDER",
        latencyMs: null,
        inputTokens: null,
        outputTokens: null,
        isSimulated: false,
      });
      return { outcome: "NO_PROVIDER", requestId };
    }
    const started = Date.now();
    let answer: Awaited<ReturnType<typeof provider.complete>>;
    try {
      answer = await provider.complete(task, prompt);
    } catch {
      answer = { kind: "UNAVAILABLE", reason: "provider error" };
    }
    const latencyMs = Date.now() - started;
    if (answer.kind !== "OK") {
      const requestId = await log({
        provider: provider.name,
        model: null,
        outputSha256: null,
        confidence: null,
        outcome: "ERROR",
        latencyMs,
        inputTokens: null,
        outputTokens: null,
        isSimulated: provider.simulated,
      });
      return { outcome: "ERROR", requestId };
    }
    const outputSha256 = sha256(JSON.stringify(answer.output) ?? "undefined");
    const common = {
      provider: provider.name,
      model: answer.model,
      outputSha256,
      latencyMs,
      inputTokens: answer.inputTokens,
      outputTokens: answer.outputTokens,
      isSimulated: provider.simulated,
    };
    const parsed = spec.schema.safeParse(answer.output);
    if (!parsed.success) {
      // AI-04: an output that does not match its schema is never applied; a person looks (the raw output is not kept).
      const requestId = await log({
        ...common,
        confidence: null,
        outcome: "INVALID_OUTPUT",
      });
      const reviewId = await this.repo.insertReview(t, {
        tenantId: actor.tenantId,
        requestId,
        task,
        subjectType: p.subject.type,
        subjectId: p.subject.id,
        proposal: null,
        confidence: null,
        reason: "INVALID_OUTPUT",
      });
      return { outcome: "INVALID_OUTPUT", requestId, reviewId };
    }
    // A message draft is always reviewed by the person who sends it, so any valid draft is usable; order
    // extraction uses the shop's owner-approved thresholds.
    const thresholds =
      task === "extractOrderIntent"
        ? (await this.policies.get(t, "ai")).value.thresholds.extractOrderIntent
        : { autoAccept: 0, review: 0 };
    const confidence = Math.round(answer.confidence * 1000) / 1000;
    const outcome = decide(confidence, thresholds);
    const requestId = await log({
      ...common,
      confidence:
        Number.isFinite(confidence) && confidence >= 0 && confidence <= 1
          ? confidence
          : null,
      outcome,
    });
    if (outcome === "AUTO_ACCEPTED")
      return { outcome, output: parsed.data, confidence, requestId };
    if (outcome === "REVIEW") {
      const reviewId = await this.repo.insertReview(t, {
        tenantId: actor.tenantId,
        requestId,
        task,
        subjectType: p.subject.type,
        subjectId: p.subject.id,
        proposal: parsed.data,
        confidence,
        reason: "LOW_CONFIDENCE",
      });
      return { outcome, output: parsed.data, confidence, requestId, reviewId };
    }
    return { outcome: "REJECTED", requestId };
  }
}

/**
 * The AI review queue. A person accepts or rejects a proposal; the decision is recorded here and announced
 * (`ai.review_decided`); the module that owns the subject applies an accepted proposal through its own use
 * case and audit. An output that failed its schema can only be rejected (AI-04).
 */
@Injectable()
export class AiReviewQueue {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: AiRepository,
    private readonly outbox: Outbox,
  ) {}

  list(
    auth: AuthContext,
    status: AiReviewRow["status"] | null,
  ): Promise<AiReviewRow[]> {
    return this.tx.inTenant(auth, (t) =>
      this.repo.listReviews(t, { status, limit: 200 }),
    );
  }

  decide(
    auth: AuthContext,
    id: string,
    p: { decision: "ACCEPT" | "REJECT"; note: string | null },
  ): Promise<AiReviewRow> {
    return this.tx.inTenant(auth, async (t) => {
      const r = await this.repo.getReview(t, id, true);
      if (!r) throw notFound();
      if (r.status !== "OPEN") throw conflict("REVIEW_ALREADY_DECIDED");
      if (p.decision === "ACCEPT" && r.reason === "INVALID_OUTPUT")
        throw conflict("INVALID_OUTPUT_CANNOT_BE_ACCEPTED");
      const status = p.decision === "ACCEPT" ? "ACCEPTED" : "REJECTED";
      await this.repo.decideReview(t, id, {
        status,
        by: auth.userId,
        note: p.note,
      });
      await this.outbox.enqueue(t, auth.tenantId, "ai.review_decided", {
        reviewId: id,
        task: r.task,
        subjectType: r.subjectType,
        subjectId: r.subjectId,
        decision: status,
        decidedBy: auth.userId,
      });
      const after = await this.repo.getReview(t, id);
      if (!after) throw notFound();
      return after;
    });
  }
}

/** Read-only access to a review for the module that owns its subject (to apply an accepted proposal). */
@Injectable()
export class AiReviewLookup {
  constructor(private readonly repo: AiRepository) {}

  get(tx: Tx, id: string): Promise<AiReviewRow | undefined> {
    return this.repo.getReview(tx, id);
  }
}
