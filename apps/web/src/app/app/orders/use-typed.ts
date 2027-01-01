'use client';

import { useState } from 'react';
import { stillTyped, type TypedOver } from '../../../lib/review-queue';

/** Boxes that show what an order says (`now`) until somebody types over it. */
export function useTyped<K extends string>(now: Readonly<Record<K, string>>): { text: Record<K, string>; type: (key: K, text: string) => void } {
  const [typed, setTyped] = useState<Partial<Record<K, TypedOver>>>({});
  const still = stillTyped(typed, now);
  if (still !== typed) setTyped(still);
  const text: Record<K, string> = { ...now };
  for (const key of Object.keys(still) as K[]) text[key] = still[key]!.text;
  return { text, type: (key, to) => setTyped((before) => ({ ...before, [key]: { over: now[key], text: to } })) };
}
