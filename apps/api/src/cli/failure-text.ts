import { loadConfig, type AppConfig } from '../config';
import { AppError } from '../shared/application/errors';
import { describeError } from '../shared/infrastructure/observability/job-log';

/** A start refusal in our own fixed words. */
export class Refusal extends Error {}

export function configOrRefuse(): AppConfig {
  try {
    return loadConfig();
  } catch (err) {
    throw new Refusal(err instanceof Error ? err.message : 'Invalid configuration');
  }
}

/** The refusals of `queue:replay` and `queue:dead`, in words for the person who runs it. */
const WORDS: Readonly<Record<string, string>> = {
  SHOP_NOT_FOUND: 'there is no shop with this id',
  EVENT_NOT_FOUND: 'this shop has no event with this id',
  EVENT_NOT_DEAD: 'the event is not dead (already replayed, waiting, running or done); nothing was changed',
  TOPIC_NOT_REPLAYABLE: 'events of this topic cannot be replayed',
  ACTOR_NOT_AUTHORIZED: 'the actor is not an active member of this shop, nor an operator with a valid assignment and authorization',
  MFA_ENROLLMENT_REQUIRED: 'the actor must set up two-factor login first',
  FORBIDDEN: 'the actor lacks the permission for this topic',
};

/** What a command prints when it fails: fixed words, or an error's class and code only (ADR-022 WO-1). Never its message. */
export function failureText(err: unknown): string {
  if (err instanceof Refusal) return err.message;
  if (err instanceof AppError && Object.hasOwn(WORDS, err.code)) {
    const missing = Array.isArray(err.details.missing) ? `: ${err.details.missing.join(', ')}` : '';
    return `${err.code}: ${WORDS[err.code]}${missing}`;
  }
  return JSON.stringify(describeError(err));
}
