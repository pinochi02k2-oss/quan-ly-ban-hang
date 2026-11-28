import type { AppConfig } from "../../../config";
import {
  AiProvider,
  AiProviders,
  type ProviderAnswer,
} from "../application/ports";
import type { TaskName } from "../domain/tasks";

/**
 * A scripted AI provider for tests and demos (ADR-010). It answers from a queue of scripted outputs and
 * records the prompts it received (AI-06 checks them). With an empty script it is "not configured", so the
 * system behaves as with no provider at all. Never bound in production.
 */
export class SimulatedAiProvider extends AiProvider {
  readonly name = "simulated";
  readonly simulated = true;
  readonly prompts: { task: TaskName; prompt: string }[] = [];
  private readonly script: ProviderAnswer[] = [];

  /** Queues the next answers (tests only). */
  enqueue(...answers: ProviderAnswer[]): void {
    this.script.push(...answers);
  }

  get armed(): boolean {
    return this.script.length > 0;
  }

  complete(task: TaskName, prompt: string): Promise<ProviderAnswer> {
    this.prompts.push({ task, prompt });
    return Promise.resolve(
      this.script.shift() ?? {
        kind: "UNAVAILABLE",
        reason: "no scripted answer",
      },
    );
  }
}

/**
 * Providers bound in an environment. No real provider is bound (no account, and no consent decision to send
 * customer text outside): the system runs on its rules (AI-05). The simulator is bound outside production
 * and counts as configured only while it has scripted answers.
 */
export class BoundAiProviders extends AiProviders {
  readonly simulator: SimulatedAiProvider | undefined;

  constructor(environment: AppConfig["NODE_ENV"]) {
    super();
    this.simulator =
      environment === "production" ? undefined : new SimulatedAiProvider();
  }

  current(): AiProvider | undefined {
    return this.simulator?.armed ? this.simulator : undefined;
  }
}
