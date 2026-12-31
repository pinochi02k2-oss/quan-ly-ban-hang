'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import type { WriteName } from '../../../lib/change-form';
import { changeErrorText } from '../../../lib/order-changes';

interface Note {
  ok: boolean;
  text: string;
}

/**
 * One form: sends what it says, one attempt at a time, and shows what came of it. The key changes only after a success, so for a write that
 * takes one a repeat after a lost answer gets the answer of the first attempt. The API refuses most repeats without a key, but it would store
 * a new address or an outcome of a change twice, so the note after a lost answer says to look first.
 */
export function useWrite(name: WriteName, id: string, errorText = changeErrorText) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const inFlight = useRef(false);
  const key = useRef<string>(crypto.randomUUID());

  /** The answer, or null when it was refused or got lost. */
  async function send(body: Record<string, unknown>, p: { done: string; version?: number }): Promise<{ id?: string } | null> {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch(`/bff/order-changes/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, body, key: key.current, version: p.version }) });
      const answer = (await res.json().catch(() => ({}))) as { id?: string; code?: string };
      if (!res.ok) {
        setNote({ ok: false, text: errorText(answer.code, res.status) });
        return null;
      }
      key.current = crypto.randomUUID();
      setNote({ ok: true, text: p.done });
      router.refresh();
      return answer;
    } catch {
      setNote({ ok: false, text: errorText('NETWORK', 0) });
      router.refresh();
      return null;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return { busy, note, refuse: (code: string) => setNote({ ok: false, text: errorText(code, 400) }), send };
}

export function WriteNote({ note }: { note: Note | null }) {
  return (
    note && (
      <p role={note.ok ? 'status' : 'alert'} className={note.ok ? 'muted' : 'error'} data-testid="write-note">
        {note.text}
      </p>
    )
  );
}
