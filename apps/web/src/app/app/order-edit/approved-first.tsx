'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import type { undoesText } from '../../../lib/order-edit';

/**
 * Before the first change of an order: which approvals it would undo. The forms open when somebody goes on, and stay open. The warning stays
 * above them as long as there is something to undo, also when it comes while they are open.
 */
export function ApprovedFirst({ undoes, linkToVersions, children }: { undoes: ReturnType<typeof undoesText>; linkToVersions: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  if (!undoes && !open) setOpen(true);
  return (
    <>
      {undoes && (
        <section className="card" data-testid="approved-first" aria-label="Đơn đã duyệt mà chưa gửi">
          <p>
            <strong>{undoes.what}</strong> {undoes.advice}
          </p>
          {linkToVersions && (
            <p>
              <Link href="/app/batches">Mở trang Duyệt đơn xuất →</Link>
            </p>
          )}
          {!open && (
            <button type="button" className="secondary" onClick={() => setOpen(true)}>
              Vẫn sửa
            </button>
          )}
        </section>
      )}
      {open && children}
    </>
  );
}
