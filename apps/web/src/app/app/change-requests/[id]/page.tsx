import Link from 'next/link';
import { CHANGE_CHOICES, cancellationChoices } from '../../../../lib/change-form';
import { changeLines, contentOf, heldContent, partLines } from '../../../../lib/change-view';
import { fillPath, formatVnd, label, vnTime } from '../../../../lib/format';
import { isUuid, orderCode } from '../../../../lib/holds';
import {
  changeEvidenceHref,
  codSentLabel,
  FAILURE_LABEL,
  heldLabel,
  KIND_LABEL,
  OUTCOME_LABEL,
  PARCEL_STATE_LABEL,
  PART_LABEL,
  statusLabel,
  who,
  type OrderContent,
  type OrderOptions,
  type PortalPart,
  type RequestDetail,
} from '../../../../lib/order-changes';
import { streets } from '../../../../lib/places';
import { api, type Me } from '../../../../lib/session';
import { DecisionForm } from './decision-form';
import { FinishButton } from './finish-button';
import { OutcomeForm } from './outcome-form';
import { WithdrawForm } from './withdraw-form';

export const dynamic = 'force-dynamic';

const NEXT_STEP: Readonly<Record<string, string>> = {
  CARRIER: 'Chờ hãng: chưa rõ hãng đã huỷ hay chưa, hoặc còn một kiện khác của đơn này đang đi. Hỏi lại hãng rồi ghi kết quả.',
  HOLD: 'Đơn đang bị giữ vì có người báo một vận đơn thứ hai. Giải quyết hold ở trang đơn hàng trước, rồi đơn tự huỷ.',
  REFUND: 'Hãng không còn giữ kiện nào. Shop còn giữ tiền của khách: hoàn tiền và xác minh khoản hoàn xong thì đơn tự huỷ.',
};

const Lines = ({ of }: { of: string[] }) => of.map((text, i) => <div key={i}>{text}</div>);

/** What was written down last about one part, or null for nothing. */
const lastSaid = (p: PortalPart): string | null =>
  p.outcome && [OUTCOME_LABEL[p.outcome], p.reason && label(FAILURE_LABEL, p.reason), p.codOnPortal && `COD trên cổng: ${formatVnd(p.codOnPortal)}`, p.recordedAt && vnTime(p.recordedAt)].filter(Boolean).join(' · ');

/**
 * One request to change or to cancel an order that a carrier has (step E4 of 11.E): what the carrier holds beside what is asked for, the
 * decision, what is to be done on the portal of the carrier, and what came of it. The forms follow the permissions; the API decides in any case.
 */
export default async function ChangeRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const missing = <p role="alert" data-testid="request-not-found">Không tìm thấy yêu cầu.</p>;
  if (!isUuid(id)) return missing;
  const [request, me] = await Promise.all([api<RequestDetail>(fillPath('/api/v1/order-change-requests/{id}', { id })), api<Me>('/api/v1/me')]);
  if (request.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xem đơn hàng.</p>;
  if (request.status === 404) return missing;
  const r = request.body;
  const [order, options] = request.status === 200 ? await Promise.all([api<OrderContent>(fillPath('/api/v1/orders/{id}', { id: r.orderId })), api<OrderOptions>(fillPath('/api/v1/orders/{id}/change-options', { id: r.orderId }))]) : [];
  if (order?.status !== 200 || options?.status !== 200 || me.status !== 200) return <p role="alert">Không tải được dữ liệu.</p>;

  const mine = r.requestedBy === me.body.userId;
  const may = (permission: string) => me.body.permissions.includes(permission);
  const cancels = r.kind === 'CANCEL_AFTER_SUBMISSION';
  const members = may('members.read') ? await api<{ items: { userId: string; displayName: string }[] }>('/api/v1/members') : null;
  const names = new Map(members?.status === 200 ? members.body.items.map((m) => [m.userId, m.displayName]) : []);
  const person = (userId: string | null) => who(userId, me.body.userId, names);
  const [heldAt, askedAt, nowAt] = await streets([r.before?.address, r.change?.address, order.body.shipTo]);
  const now = options.body.parcel;
  const moved = now !== null && (now.state !== r.parcel.state || now.waybill !== r.parcel.waybill);
  const toDo = r.portal.filter((p) => p.toDo);
  const held = r.before && heldContent(r.before, r.erased);
  const wanted = contentOf(order.body);
  return (
    <>
      <p>
        <Link href="/app/change-requests">← Yêu cầu đổi hoặc huỷ đơn</Link>
      </p>
      <h1>
        {KIND_LABEL[r.kind]} <code>{orderCode(r.orderId)}</code>
      </h1>
      <p>
        <span className="badge" data-testid="request-status">
          {statusLabel(r.kind, r.status)}
        </span>{' '}
        ·{' '}
        <Link href={`/app/orders/${r.orderId}`} title={r.orderId}>
          Mở đơn hàng
        </Link>{' '}
        · {vnTime(r.requestedAt)}, {person(r.requestedBy)} tạo
      </p>
      <p data-testid="request-reason">Lý do: {r.reason}</p>

      <section className="card" aria-label="Kiện hàng" data-testid="request-parcel">
        <h2>Kiện hàng</h2>
        <p>
          {r.parcel.carrierCode} {r.parcel.waybill && <code>{r.parcel.waybill}</code>} · {codSentLabel(r.parcel.state)}: {formatVnd(r.parcel.codSent)} · lúc tạo yêu cầu: {label(PARCEL_STATE_LABEL, r.parcel.state)}
        </p>
        {moved && (
          <p data-testid="parcel-now">
            Hiện giờ: {now.waybill && <code>{now.waybill}</code>} {label(PARCEL_STATE_LABEL, now.state)}
          </p>
        )}
        {!r.parcel.tracked && (
          <p className="error">
            Hệ thống không theo dõi được kiện này, nên trạng thái ở trên có thể đã cũ. Xem trên cổng của hãng trước.
            {r.noPickupStated && ' Người tạo yêu cầu đã xác nhận: cổng của hãng chưa ghi là đã lấy hàng.'}
          </p>
        )}
      </section>

      {r.before && r.change && (
        <>
          <h2>Đổi những gì</h2>
          {r.erased && <p className="muted">Thông tin của khách này đã được xoá theo yêu cầu, nên không còn địa chỉ và ghi chú.</p>}
          {r.exact === false && <p className="muted">Sau khi gửi hãng, đơn này còn được đổi theo cách khác. Cột “Hãng đang giữ” có thể khác với kiện hàng thật.</p>}
          <div className="table-wrap">
            <table data-testid="request-content">
              <thead>
                <tr>
                  <th>Phần</th>
                  <th>{heldLabel(r.parcel.state)}</th>
                  <th>Đổi thành</th>
                </tr>
              </thead>
              <tbody>
                {[...r.parts, ...r.undoParts].map((part) => (
                  <tr key={part}>
                    <td>
                      {PART_LABEL[part]}
                      {r.undoParts.includes(part) && <div className="muted">Trả lại như kiện hàng đang có</div>}
                    </td>
                    <td>
                      <Lines of={partLines(part, held!, heldAt!)} />
                    </td>
                    <td>
                      <Lines of={changeLines(part, r, askedAt!)} />
                      {r.status === 'REQUESTED' && r.undoParts.includes(part) && (
                        <div className="muted" data-testid={`order-says-${part}`}>
                          Đơn đang ghi: <Lines of={partLines(part, wanted, nowAt!, held!)} />
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                <tr>
                  <td>COD</td>
                  <td>{formatVnd(r.parcel.codSent)}</td>
                  <td data-testid="cod-after">{r.cod.after === null ? '—' : formatVnd(r.cod.after)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}

      {r.status === 'REQUESTED' && (
        <>
          {may('orders.change_request.approve') && !mine ? (
            <DecisionForm requestId={r.id} cancels={cancels} parcelState={now?.state ?? r.parcel.state} />
          ) : (
            <p data-testid="waits-for-approver">
              {mine ? 'Bạn là người tạo yêu cầu này, nên một người khác phải duyệt.' : 'Chờ người có vai trò “Duyệt thay đổi đơn đã gửi” duyệt.'}
            </p>
          )}
          {may('orders.manage') && <WithdrawForm requestId={r.id} />}
        </>
      )}

      {toDo.length > 0 && (
        <section data-testid="portal-work" aria-label="Làm trên cổng của hãng">
          <h2>Làm trên cổng của hãng</h2>
          <p>
            Mở vận đơn {r.parcel.waybill && <code>{now?.waybill ?? r.parcel.waybill}</code>} trên cổng của {r.parcel.carrierCode}, sửa từng phần dưới đây cho giống đơn, rồi ghi lại kết quả.
          </p>
          {toDo.map((p) => (
            <div key={p.part} className="card" data-testid={`portal-${p.part}`}>
              <h3>{PART_LABEL[p.part]}</h3>
              <div className="beside">
                <div>
                  <div className="muted">Trên cổng đang là</div>
                  <Lines of={partLines(p.part, held!, heldAt!, wanted)} />
                </div>
                <div>
                  <div className="muted">Sửa thành</div>
                  <Lines of={partLines(p.part, wanted, nowAt!, held!)} />
                </div>
              </div>
              {(p.part === 'GOODS' || p.part === 'MONEY') && (
                <p>
                  COD trên cổng phải là <strong>{formatVnd(r.cod.now)}</strong>.
                </p>
              )}
              {p.outcome && <p className="muted">Lần ghi gần nhất: {lastSaid(p)}</p>}
              {p.outcome === 'FAILED' && (
                <p>
                  Đơn và kiện hàng đang khác nhau. Thử lại trên cổng của hãng, hoặc{' '}
                  <Link href={`/app/orders/${r.orderId}/change`}>tạo yêu cầu trả đơn lại như kiện hàng</Link>.
                </p>
              )}
              {may('orders.manage') && <OutcomeForm requestId={r.id} part={p.part} choices={CHANGE_CHOICES} codNow={r.cod.now} />}
            </div>
          ))}
        </section>
      )}

      {cancels && r.status === 'APPROVED' && (
        <section className="card" data-testid="cancellation-work" aria-label="Huỷ đơn">
          <h2>Việc tiếp theo</h2>
          <p data-testid="next-step">
            {r.waitsFor === 'PORTAL' ? (
              <>
                Huỷ vận đơn <code>{now?.waybill ?? r.parcel.waybill}</code> trên cổng của {now?.carrierCode ?? r.parcel.carrierCode}, chụp màn hình, rồi ghi lại kết quả.
              </>
            ) : (
              (NEXT_STEP[r.waitsFor ?? ''] ?? 'Không còn gì phải chờ.')
            )}
          </p>
          {may('orders.manage') && (r.waitsFor === null ? <FinishButton requestId={r.id} /> : <OutcomeForm key={r.waitsFor} requestId={r.id} choices={cancellationChoices(r.waitsFor, now?.tracked ?? r.parcel.tracked)} codNow={r.cod.now} />)}
        </section>
      )}

      <h2>Lịch sử</h2>
      <ol className="history" data-testid="request-history">
        <li>
          {vnTime(r.requestedAt)} · {person(r.requestedBy)} tạo yêu cầu
        </li>
        {r.decidedAt && (
          <li>
            {vnTime(r.decidedAt)} · {person(r.decidedBy)} {r.status === 'REJECTED' ? 'từ chối' : 'duyệt'}
            {r.decisionNote && <> — {r.decisionNote}</>}
          </li>
        )}
        {r.withdrawnAt && (
          <li>
            {vnTime(r.withdrawnAt)} · {person(r.withdrawnBy)} rút lại{r.withdrawReason && <> — {r.withdrawReason}</>}
          </li>
        )}
        {r.events.map((e) => (
          <li key={e.id}>
            {vnTime(e.recordedAt)} · {e.recordedBy ? `${person(e.recordedBy)} ghi` : 'hãng báo'}: {e.part && `${PART_LABEL[e.part]}: `}
            {e.parcelEnd ? label(PARCEL_STATE_LABEL, e.parcelEnd) : OUTCOME_LABEL[e.outcome]}
            {e.reason && <> ({label(FAILURE_LABEL, e.reason)})</>}
            {e.codOnPortal && <> · COD trên cổng: {formatVnd(e.codOnPortal)}</>}
            {e.note && <> — {e.note}</>}
            {e.hasEvidence && (
              <>
                {' '}
                <a href={changeEvidenceHref(r.id, e.id)} data-testid="outcome-evidence">
                  Tải tệp
                </a>
              </>
            )}
          </li>
        ))}
      </ol>
    </>
  );
}
