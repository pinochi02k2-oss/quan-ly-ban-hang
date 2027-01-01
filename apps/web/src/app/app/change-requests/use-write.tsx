'use client';

import { useRouter } from 'next/navigation';
import { createContext, useContext, useRef, useState, useTransition, type ReactNode } from 'react';
import type { WriteName } from '../../../lib/change-form';
import { changeErrorText } from '../../../lib/order-changes';

interface Note {
  ok: boolean;
  text: string;
  /** Of the refusal; NETWORK when no answer came. */
  code?: string;
}

const Page = createContext<{ loading: boolean; reload: () => void } | null>(null);

/**
 * Around forms that keep what somebody has typed when the page loads anew. So it loads anew after every refusal, too: that often means that
 * the page is out of date. Until it shows the new state none of them can send, because they would send the old version of the order.
 */
export function KeepsTyped({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [loading, start] = useTransition();
  return <Page.Provider value={{ loading, reload: () => start(() => router.refresh()) }}>{children}</Page.Provider>;
}

interface Sending {
  done: string;
  version?: number;
  /** Another write than the one of the form, for two buttons with one place for what came of them. */
  name?: WriteName;
}

/**
 * One form: sends what it says, one attempt at a time, and shows what came of it. The key changes only after a success, so for a write that
 * takes one a repeat after a lost answer gets the answer of the first attempt. The API refuses most repeats without a key, but it would store
 * a new address or an outcome of a change twice, so the note after a lost answer says to look first. The page is not loaded anew then: without
 * a connection the browser would leave it, with everything that was typed.
 */
export function useWrite(name: WriteName, id: string, errorText = changeErrorText) {
  const router = useRouter();
  const page = useContext(Page);
  const reload = page?.reload ?? (() => router.refresh());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const inFlight = useRef(false);
  const key = useRef<string>(crypto.randomUUID());

  /** The answer, or null when it was refused or got lost. */
  async function send(body: Record<string, unknown>, p: Sending): Promise<{ id?: string } | null> {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch(`/bff/order-changes/${p.name ?? name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, body, key: key.current, version: p.version }) });
      const answer = (await res.json().catch(() => ({}))) as { id?: string; code?: string };
      if (!res.ok) {
        setNote({ ok: false, text: errorText(answer.code, res.status), code: answer.code });
        page?.reload();
        return null;
      }
      key.current = crypto.randomUUID();
      setNote({ ok: true, text: p.done });
      reload();
      return answer;
    } catch {
      setNote({ ok: false, text: errorText('NETWORK', 0), code: 'NETWORK' });
      return null;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return { busy: busy || page?.loading === true, note, refuse: (code: string) => setNote({ ok: false, text: errorText(code, 400) }), send };
}

export function WriteNote({ note, id }: { note: Note | null; id?: string }) {
  return (
    note && (
      <p id={id} role={note.ok ? 'status' : 'alert'} className={note.ok ? 'muted' : 'error'} data-testid="write-note">
        {note.text}
      </p>
    )
  );
}
