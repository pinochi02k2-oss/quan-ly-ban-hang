'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { searchErrorText, type ListedOrder } from '../../../lib/order-edit';
import { WorklistTable } from './worklist-table';

interface Page {
  items: ListedOrder[];
  nextCursor: string | null;
}

/** The browser keeps the search beside this entry of its history, never in the address: whoever opens an order and goes back finds the same again. */
const kept = (): unknown => (window.history.state as { buyer?: unknown } | null)?.buyer;
const keep = (buyer: string | undefined) => window.history.replaceState({ ...(window.history.state as object | null), buyer }, '');

/** Finds orders by their buyer. What it finds takes the place of the list (`children`) until somebody closes the search. */
export function BuyerSearch({ mayEdit, children }: { mayEdit: boolean; children: ReactNode }) {
  const [typed, setTyped] = useState('');
  const [found, setFound] = useState<(Page & { buyer: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  useEffect(() => {
    const buyer = kept();
    if (typeof buyer !== 'string') return;
    setTyped(buyer);
    void find(buyer);
  }, []);

  /** `more`: what comes after the orders that are shown. */
  async function find(buyer: string, more?: Page) {
    if (inFlight.current || !buyer) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/bff/order-search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ buyer, cursor: more?.nextCursor ?? undefined }) });
      const answer = (await res.json()) as Page & { code?: string };
      if (!res.ok) return setError(searchErrorText(answer.code, res.status));
      keep(buyer);
      setFound({ buyer, items: [...(more?.items ?? []), ...answer.items], nextCursor: answer.nextCursor });
    } catch {
      setError(searchErrorText('NETWORK', 0));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <form
        className="card"
        role="search"
        aria-label="Tìm đơn theo khách"
        data-testid="buyer-search"
        onSubmit={(e) => {
          e.preventDefault();
          void find(typed.trim());
        }}
      >
        <label htmlFor="buyer">Tìm đơn theo tên khách (gõ một phần, không cần dấu) hoặc cả số điện thoại</label>
        <input id="buyer" type="search" autoComplete="off" maxLength={100} value={typed} onChange={(e) => setTyped(e.target.value)} />
        <div className="buttons">
          <button type="submit" disabled={busy || !typed.trim()}>
            Tìm đơn
          </button>
          {found && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                keep(undefined);
                setFound(null);
                setTyped('');
              }}
            >
              Bỏ tìm, xem lại danh sách
            </button>
          )}
        </div>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {found && (
          <p role="status" data-testid="buyer-found">
            {found.items.length === 0 ? `Không thấy đơn nào của “${found.buyer}”.` : `${found.items.length} đơn của “${found.buyer}”${found.nextCursor ? ', và còn nữa' : ''}, mới nhất trước.`}
          </p>
        )}
      </form>
      {found ? (
        <>
          {found.items.length > 0 && <WorklistTable orders={found.items} mayEdit={mayEdit} />}
          {found.nextCursor && (
            <button type="button" className="secondary" disabled={busy} onClick={() => void find(found.buyer, found)}>
              Xem thêm
            </button>
          )}
        </>
      ) : (
        children
      )}
    </>
  );
}
