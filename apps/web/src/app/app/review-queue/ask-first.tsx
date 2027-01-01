'use client';

import { useState } from 'react';

/**
 * A button that asks once before it does something. `name` says it in full where several have the same `label`. The keyboard stays with it:
 * the question opens on the harmless answer, and both answers lead back to the button. So that is never `disabled`: it would lose the
 * keyboard while something is sent.
 */
export function AskFirst({ label, name = label, question, yes, busy, onYes }: { label: string; name?: string; question: string; yes: string; busy: boolean; onYes: () => void }) {
  const [asking, setAsking] = useState(false);
  const [answered, setAnswered] = useState(false);
  const answer = () => {
    setAsking(false);
    setAnswered(true);
  };
  if (!asking)
    return (
      <button type="button" className="secondary" aria-label={name} autoFocus={answered} aria-disabled={busy} onClick={() => !busy && setAsking(true)}>
        {label}
      </button>
    );
  return (
    <div role="group" aria-label={name}>
      <p>{question}</p>
      <div className="buttons">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            answer();
            onYes();
          }}
        >
          {yes}
        </button>
        <button type="button" className="secondary" autoFocus onClick={answer}>
          Thôi
        </button>
      </div>
    </div>
  );
}
