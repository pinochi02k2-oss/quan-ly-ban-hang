'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { CONTACT_DATA_ERROR_TEXT } from '../../../../lib/contact-data';
import { formatVnd, label, PAYMENT_STATUS_LABEL } from '../../../../lib/format';

export interface ReviewItem {
  id: string;
  orderRef: string;
  merchandiseTotal: string;
  netVerifiedPaid: string;
  finalCod: string;
  paymentStatus: string;
  addressResult: 'VALID' | 'NEEDS_REVIEW' | 'INVALID';
  exceptionCodes: string[];
  ineligibleReasons: string[];
  row: { customerName: string; phone: string; provinceName: string; wardName: string; addressLine: string; products: string[]; variants: string[]; quantities: number[]; deliveryNotes: string };
  outcome: 'APPROVED' | 'REJECTED' | null;
  outcomeReason: string | null;
  /** The carrier submission of this item (8.3), if any. */
  shipping: { status: string; waybill: string | null; errorCode: string | null } | null;
}

const SHIPPING_LABEL: Record<string, string> = {
  REQUESTING: 'Đang gửi',
  SUCCEEDED: 'Đã tạo vận đơn',
  FAILED_RETRYABLE: 'Lỗi, có thể gửi lại',
  FAILED_FINAL: 'Bị hãng từ chối',
  UNKNOWN_NEEDS_RECONCILIATION: 'Đang đối soát với hãng',
  MANUAL_RECONCILIATION: 'Cần đối soát thủ công',
  MANUAL_SUBMITTING: 'Đang nộp thủ công (File B)',
};

const ADDRESS_LABEL = { VALID: 'Hợp lệ', NEEDS_REVIEW: 'Cần kiểm tra', INVALID: 'Không hợp lệ' } as const;
const ERROR_TEXT: Record<string, string> = {
  STALE_VERSION: 'Dữ liệu đã thay đổi sau khi phiên bản được tạo. Hệ thống sẽ tạo phiên bản mới; hãy duyệt lại phiên bản mới.',
  VERSION_NOT_CURRENT: 'Phiên bản này không còn chờ duyệt.',
  SOD_VIOLATION: 'Bạn đã tạo phiên bản này nên không thể tự duyệt (tách biệt nhiệm vụ).',
  ITEM_NOT_ELIGIBLE: 'Có đơn không đủ điều kiện duyệt.',
  FILES_MISSING: 'File A/B của phiên bản chưa sẵn sàng.',
  NOTHING_TO_APPROVE: 'Không có đơn nào để duyệt.',
  FORBIDDEN: 'Bạn không có quyền duyệt.',
  ...CONTACT_DATA_ERROR_TEXT,
};

/**
 * The read-only snapshot as a table, plus the decision controls for an approver. The buttons are a
 * convenience: the API re-checks every rule (V-1..V-9) and refuses anything that does not pass.
 */
export function ReviewTable({ versionId, contentHash, items, canDecide }: { versionId: string; contentHash: string; items: ReviewItem[]; canDecide: boolean }) {
  const router = useRouter();
  const eligible = useMemo(() => items.filter((i) => i.ineligibleReasons.length === 0).map((i) => i.id), [items]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(eligible));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/bff/approvals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ versionId, idempotencyKey: crypto.randomUUID(), decision: { ...body, contentHashSeen: contentHash } }),
      });
      if (!res.ok) {
        const p = (await res.json().catch(() => ({}))) as { code?: string };
        setError(ERROR_TEXT[p.code ?? ''] ?? `Không duyệt được (${p.code ?? res.status}).`);
        return;
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="table-wrap">
        <table data-testid="review-table">
          <thead>
            <tr>
              {canDecide && <th aria-label="Chọn" />}
              <th>Mã đơn</th>
              <th>Người nhận</th>
              <th>Điện thoại</th>
              <th>Địa chỉ</th>
              <th>Sản phẩm</th>
              <th>Thanh toán</th>
              <th>Tiền hàng</th>
              <th>Đã thanh toán</th>
              <th>COD</th>
              <th>Cảnh báo</th>
              <th>Kết quả</th>
              <th>Vận đơn</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => {
              const blocked = i.ineligibleReasons.length > 0;
              return (
                <tr key={i.id} data-testid={`item-${i.orderRef}`} className={blocked ? 'blocked' : undefined}>
                  {canDecide && (
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Chọn ${i.orderRef}`}
                        disabled={blocked}
                        checked={selected.has(i.id)}
                        onChange={(e) => {
                          const next = new Set(selected);
                          if (e.target.checked) next.add(i.id);
                          else next.delete(i.id);
                          setSelected(next);
                        }}
                      />
                    </td>
                  )}
                  <td>{i.orderRef}</td>
                  <td>{i.row.customerName || '—'}</td>
                  <td>{i.row.phone || '—'}</td>
                  <td>
                    {[i.row.addressLine, i.row.wardName, i.row.provinceName].filter(Boolean).join(', ') || '—'}
                    <br />
                    <span className={`badge addr-${i.addressResult.toLowerCase()}`}>{ADDRESS_LABEL[i.addressResult]}</span>
                  </td>
                  <td>
                    {i.row.products.map((p, n) => (
                      <div key={n}>
                        {p}
                        {i.row.variants[n] ? ` ${i.row.variants[n]}` : ''} ×{i.row.quantities[n]}
                      </div>
                    ))}
                  </td>
                  <td>{label(PAYMENT_STATUS_LABEL, i.paymentStatus)}</td>
                  <td>{formatVnd(i.merchandiseTotal)}</td>
                  <td>{formatVnd(i.netVerifiedPaid)}</td>
                  <td data-testid="cod">{formatVnd(i.finalCod)}</td>
                  <td>
                    {i.exceptionCodes.map((c) => (
                      <span key={c} className="badge">
                        {c}
                      </span>
                    ))}
                    {blocked && <div className="error">Không đủ điều kiện duyệt</div>}
                  </td>
                  <td data-testid="outcome">{i.outcome === null ? '—' : `${i.outcome === 'APPROVED' ? 'Đã duyệt' : 'Từ chối'}${i.outcomeReason ? ` (${i.outcomeReason})` : ''}`}</td>
                  <td data-testid="shipping">
                    {i.shipping === null ? (
                      '—'
                    ) : (
                      <>
                        <span className="badge">{SHIPPING_LABEL[i.shipping.status] ?? i.shipping.status}</span>
                        {i.shipping.waybill && <code data-testid="waybill">{i.shipping.waybill}</code>}
                        {i.shipping.errorCode && i.shipping.status !== 'SUCCEEDED' && <div className="muted">{i.shipping.errorCode}</div>}
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {canDecide && (
        <section className="card actions" data-testid="decision-form" aria-label="Quyết định duyệt">
          <p>
            {eligible.length}/{items.length} đơn đủ điều kiện. Đơn không được chọn sẽ ghi là không duyệt.
          </p>
          <button type="button" disabled={busy || eligible.length === 0} onClick={() => submit({ decision: 'APPROVE_ALL' })}>
            Duyệt tất cả đơn hợp lệ
          </button>{' '}
          <button
            type="button"
            className="secondary"
            disabled={busy || selected.size === 0}
            onClick={() => submit({ decision: 'APPROVE_SELECTED', approveItemIds: [...selected], rejectItems: [] })}
          >
            Duyệt {selected.size} đơn đã chọn
          </button>
          <label htmlFor="reject-reason">Lý do từ chối cả phiên bản</label>
          <input id="reject-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          <button type="button" className="danger" disabled={busy || reason.trim() === ''} onClick={() => submit({ decision: 'REJECT_VERSION', reason: reason.trim() })}>
            Từ chối phiên bản
          </button>
          {error && (
            <p role="alert" className="error" data-testid="decision-error">
              {error}
            </p>
          )}
        </section>
      )}
    </>
  );
}
