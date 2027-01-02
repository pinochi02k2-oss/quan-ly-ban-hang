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

interface Sending<N, A> {
  /** What the form says when it is done; it may look at the answer. */
  done: string | ((answer: A) => string);
  version?: number;
  /** Another write than the one of the form, for two buttons with one place for what came of them. */
  name?: N;
}

/** Where a write goes: the address, and what the request says besides the write itself. */
type Place<N> = (name: N) => { url: string; also?: Record<string, unknown> };
const ORDER_CHANGES: Place<WriteName> = (name) => ({ url: `/bff/order-changes/${name}` });

/**
 * One form: sends what it says, one attempt at a time, and shows what came of it. The key changes only after a success, so for a write that
 * takes one a repeat after a lost answer gets the answer of the first attempt. The API refuses most repeats without a key, but it would store
 * a new address or an outcome of a change twice, so the note after a lost answer says to look first. The page is not loaded anew then: without
 * a connection the browser would leave it, with everything that was typed.
 */
export const useWrite = (name: WriteName, id: string, errorText = changeErrorText) => useWriteAt(ORDER_CHANGES, name, id, errorText);

/** The same for the writes of another route. */
export function useWriteAt<N extends string, A extends object = { id?: string }>(place: Place<N>, name: N, id: string, errorText: (code: string | undefined, status: number) => string) {
  const router = useRouter();
  const page = useContext(Page);
  const reload = page?.reload ?? (() => router.refresh());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const inFlight = useRef(false);
  const key = useRef<string>(crypto.randomUUID());

  /** The answer, or null when it was refused or got lost. */
  async function send(body: Record<string, unknown>, p: Sending<N, A>): Promise<A | null> {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusy(true);
    setNote(null);
    try {
      const { url, also } = place(p.name ?? name);
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...also, id, body, key: key.current, version: p.version }) });
      const answer = (await res.json().catch(() => ({}))) as A & { code?: string };
      if (!res.ok) {
        setNote({ ok: false, text: errorText(answer.code, res.status), code: answer.code });
        // Without a login the page would become the one for the login, and while the system has a fault it could become a page with an error: everything that was typed would be gone.
        if (answer.code !== 'UNAUTHENTICATED' && res.status < 500) page?.reload();
        return null;
      }
      key.current = crypto.randomUUID();
      setNote({ ok: true, text: typeof p.done === 'string' ? p.done : p.done(answer) });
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
