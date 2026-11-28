import type { Tx } from "../../../shared/application/transaction";
import type { TaskName } from "../domain/tasks";

export type ProviderAnswer =
  | {
      kind: "OK";
      output: unknown;
      confidence: number;
      model: string;
      inputTokens: number | null;
      outputTokens: number | null;
    }
  | { kind: "UNAVAILABLE"; reason: string };

/** One AI provider (ADR-009). It receives only masked text and returns raw output; nothing else. */
export abstract class AiProvider {
  abstract readonly name: string;
  abstract readonly simulated: boolean;
  abstract complete(task: TaskName, prompt: string): Promise<ProviderAnswer>;
}

/** The provider in use; undefined = none configured → callers use their deterministic rules (AI-05). */
export abstract class AiProviders {
  abstract current(): AiProvider | undefined;
}

export type RequestOutcome =
  | "AUTO_ACCEPTED"
  | "REVIEW"
  | "REJECTED"
  | "INVALID_OUTPUT"
  | "NO_PROVIDER"
  | "ERROR";

export interface AiReviewRow {
  id: string;
  requestId: string;
  task: string;
  subjectType: string;
  subjectId: string;
  proposal: unknown;
  confidence: number | null;
  reason: "LOW_CONFIDENCE" | "INVALID_OUTPUT";
  status: "OPEN" | "ACCEPTED" | "REJECTED";
  decidedBy: string | null;
  decidedAt: Date | null;
  note: string | null;
  createdAt: Date;
}

export abstract class AiRepository {
  abstract insertRequest(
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
  ): Promise<string>;
  abstract insertReview(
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
  ): Promise<string>;
  abstract listReviews(
    tx: Tx,
    p: { status: AiReviewRow["status"] | null; limit: number },
  ): Promise<AiReviewRow[]>;
  abstract getReview(
    tx: Tx,
    id: string,
    lock?: boolean,
  ): Promise<AiReviewRow | undefined>;
  abstract decideReview(
    tx: Tx,
    id: string,
    p: { status: "ACCEPTED" | "REJECTED"; by: string; note: string | null },
  ): Promise<void>;
}
