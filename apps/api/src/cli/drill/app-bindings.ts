import type { INestApplicationContext } from '@nestjs/common';
import { z } from 'zod';
import { PiiCipher } from '../../shared/application/pii';
import { Db } from '../../shared/infrastructure/db/db';
import { queryOne } from '../../shared/infrastructure/db/sql';
import { KeyRing } from '../../shared/infrastructure/security/key-ring';
import { SubmitApprovedItem } from '../../modules/shipping/application/submit-approved-item';
import type { DrillSealer, RegressionApp } from './one06-data';

/** The application's own key ring and cipher, so the drill rows are sealed exactly as the application seals them. */
export function sealerFrom(app: INestApplicationContext): DrillSealer {
  const keys = app.get(KeyRing);
  const pii = app.get(PiiCipher);
  return { prepare: (tenantId) => keys.ensure(tenantId), seal: (tenantId, field, plaintext) => pii.seal(tenantId, field, plaintext) };
}

const visible = z.object({ visible: z.number(), otherTenants: z.number() });

/** The regression's view of the application: lsc_app through Db (row-level security), the cipher, the submit use case. */
export function regressionAppFrom(app: INestApplicationContext): RegressionApp {
  const db = app.get(Db);
  const keys = app.get(KeyRing);
  const pii = app.get(PiiCipher);
  const submit = app.get(SubmitApprovedItem);
  return {
    ordersVisibleTo: async (tenantId) =>
      (await db.inTenantRaw({ tenantId }, (tx) =>
        queryOne(tx, visible, "SELECT count(*)::int AS visible, count(*) FILTER (WHERE tenant_id <> current_setting('app.tenant_id')::uuid)::int AS \"otherTenants\" FROM orders"),
      ))!,
    openRow: async (tenantId, sealed) => {
      await keys.ensure(tenantId);
      return pii.open(tenantId, 'export.row', sealed);
    },
    submitAgain: async (tenantId, approvalItemId, shippingAccountId) => {
      const r = await submit.execute({ tenantId, userId: null }, { approvalItemId, shippingAccountId });
      return { outcome: r.outcome, alreadyDone: 'alreadyDone' in r ? r.alreadyDone : false, waybill: 'waybill' in r ? r.waybill : null };
    },
  };
}
