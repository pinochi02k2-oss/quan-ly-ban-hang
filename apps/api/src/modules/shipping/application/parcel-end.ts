import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { Outbox } from '../../outbox/application/outbox.port';
import type { ShipmentStatus } from '../domain/tracking';
import { ShipmentRepository } from './shipment-ports';

/**
 * Writes down what a person saw on the portal of the carrier: a parcel was cancelled before its pickup, or one that LSC does not track
 * came back (ADR-016 §3.3, 11.E-B4 and B6). It is an event of the parcel like those of the carrier, with the source MANUAL, and follow-ups
 * stop as they do for any end. The carrier has not said so: the mark on the parcel stays until it does.
 *
 * The caller holds the lock of the order and has checked the state of its parcel (`OrderParcels.of`); the database refuses the rest.
 */
@Injectable()
export class RecordParcelEnd {
  constructor(
    private readonly shipments: ShipmentRepository,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  async execute(t: Tx, by: { tenantId: string; userId: string }, parcel: { shipmentId: string; orderId: string; status: ShipmentStatus }, end: 'CANCELLED' | 'RETURNED'): Promise<void> {
    const { shipmentId, orderId, status: from } = parcel;
    const at = new Date();
    await this.shipments.insertEvent(t, { tenantId: by.tenantId, shipmentId, source: 'MANUAL', carrierEventId: `manual:${randomUUID()}`, carrierStatusRaw: `MANUAL_${end}`, normalizedStatus: end, occurredAt: at, outcome: 'APPLIED' });
    await this.shipments.recordEnd(t, shipmentId, end, at);
    await this.audit.record(t, { tenantId: by.tenantId, actorUserId: by.userId, action: 'shipment.status_changed', entityType: 'shipment', entityId: shipmentId, data: { from, to: end, occurredAt: at.toISOString(), source: 'MANUAL' } });
    await this.outbox.enqueue(t, by.tenantId, 'shipment.status_changed', { shipmentId, orderId, from, to: end });
  }
}
