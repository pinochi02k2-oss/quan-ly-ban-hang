import { randomBytes } from 'node:crypto';
import pg from 'pg';

/**
 * Creates an isolated shop with an owner (privileged → must enroll 2FA) and an order-staff user
 * (password only), plus for the approval flow (7.7) a second owner who prepares data through the API
 * and a shop manager (approver), and for a refund (11.E) somebody of the finances. Credentials are generated per run and passed to tests via environment variables.
 * Uses the compiled platform provisioning code (admin connection), exactly like the seed CLI.
 */
type Provisioning = {
  createUser: (db: pg.Client, u: { email: string; displayName: string; password: string }) => Promise<string>;
  provisionTenant: (db: pg.Client, t: { slug: string; name: string; ownerUserId: string }) => Promise<string>;
  addMember: (db: pg.Client, m: { tenantId: string; userId: string; roleCodes: string[] }) => Promise<string>;
};

/** The reader of the handshake and the check of the marker, compiled with the API (ADR-018 D8.4, S7c). */
type Guard = {
  readHandshake: (file: string | undefined) => { adminUrl: string };
  verifyMarker: (client: pg.Client, handshake: { adminUrl: string }) => Promise<void>;
};

export default async function globalSetup() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- reason: Playwright loads e2e files as CommonJS; this reuses the compiled API code (CJS) instead of duplicating it.
  const { createUser, provisionTenant, addMember } = require('../../api/dist/modules/tenancy/infrastructure/provisioning.js') as Provisioning;
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- reason: same; the guard reads the handshake that the end-to-end script wrote.
  const { readHandshake, verifyMarker } = require('../../api/dist/shared/infrastructure/e2e-guard.js') as Guard;
  // The database comes from the handshake and from nothing else: the parent passes no DATABASE_* variable.
  const handshake = readHandshake(process.env.LSC_E2E_HANDSHAKE);
  const sfx = randomBytes(3).toString('hex');
  const pw = () => `Pw-${randomBytes(9).toString('base64url')}`;
  const client = new pg.Client({ connectionString: handshake.adminUrl });
  await client.connect();
  try {
    // Before the first write: this must be the database that the script made for this run.
    await verifyMarker(client, handshake);
    // approval.spec.ts opens its own admin connections (seeding, a read of the notifications). It gets the URL of this
    // database only, from the handshake and only after the marker check, and not from the environment of the parent.
    process.env.DATABASE_ADMIN_URL = handshake.adminUrl;
    const owner = { email: `e2e-owner.${sfx}@example.test`, password: pw() };
    const staff = { email: `e2e-staff.${sfx}@example.test`, password: pw() };
    const ownerId = await createUser(client, { ...owner, displayName: 'Chủ shop E2E' });
    const slug = `e2e-${sfx}`;
    const tenantId = await provisionTenant(client, { slug, name: `Shop E2E ${sfx}`, ownerUserId: ownerId });
    const staffId = await createUser(client, { ...staff, displayName: 'Nhân viên E2E' });
    await addMember(client, { tenantId, userId: staffId, roleCodes: ['order_staff'] });
    const builder = { email: `e2e-builder.${sfx}@example.test`, password: pw() };
    const manager = { email: `e2e-manager.${sfx}@example.test`, password: pw() };
    const finance = { email: `e2e-finance.${sfx}@example.test`, password: pw() };
    await addMember(client, { tenantId, userId: await createUser(client, { ...builder, displayName: 'Người chuẩn bị E2E' }), roleCodes: ['shop_owner'] });
    await addMember(client, { tenantId, userId: await createUser(client, { ...manager, displayName: 'Quản lý duyệt E2E' }), roleCodes: ['shop_manager'] });
    await addMember(client, { tenantId, userId: await createUser(client, { ...finance, displayName: 'Kế toán E2E' }), roleCodes: ['finance_reviewer'] });
    Object.assign(process.env, {
      E2E_TENANT: slug,
      E2E_OWNER_EMAIL: owner.email,
      E2E_OWNER_PASSWORD: owner.password,
      E2E_STAFF_EMAIL: staff.email,
      E2E_STAFF_PASSWORD: staff.password,
      E2E_BUILDER_EMAIL: builder.email,
      E2E_BUILDER_PASSWORD: builder.password,
      E2E_MANAGER_EMAIL: manager.email,
      E2E_MANAGER_PASSWORD: manager.password,
      E2E_FINANCE_EMAIL: finance.email,
      E2E_FINANCE_PASSWORD: finance.password,
    });
  } finally {
    await client.end();
  }
}
