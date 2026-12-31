import { readCarefully } from './careful-reading';
import type { LineupEntry } from './comment-parser';

export interface Suggestion {
  /** AI: a guess, and the page says so. */
  by: 'RULES' | 'AI';
  variantId: string | null;
  quantity: number | null;
}

/** What the AI has read in the comment. */
export interface Proposal {
  isOrder: boolean;
  liveCode: string | null;
  quantity: number;
  variantHint: string | null;
}

/**
 * What the form for a waiting comment is filled in with: only what is safe. An empty field makes a person read, a wrong one is accepted in a
 * hurry. The AI counts where the rules do not understand the text. It has to name the goods by itself, and read together with the words of
 * the buyer they have to be the same: so it does not contradict them.
 */
export function suggest(text: string, lineup: readonly LineupEntry[], ai: Proposal | null, allowed: (variantId: string) => boolean): Suggestion | null {
  const { cancels, asks, clear, liveCodes, variantId, quantity } = readCarefully(text, lineup);
  if (cancels || asks) return null;
  if (clear && variantId && allowed(variantId)) return { by: 'RULES', variantId, quantity };
  if (ai?.isOrder && ai.liveCode) {
    const words = `${ai.liveCode} ${ai.variantHint ?? ''}`;
    const goods = readCarefully(words, lineup).variantId;
    const both = readCarefully(`${text} ${words}`, lineup);
    if (goods && both.variantId === goods && allowed(goods)) return { by: 'AI', variantId: goods, quantity: both.quantity === ai.quantity ? ai.quantity : null };
  }
  return clear && liveCodes.length === 1 && quantity !== null ? { by: 'RULES', variantId: null, quantity } : null;
}
