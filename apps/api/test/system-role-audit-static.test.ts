import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS = path.join(__dirname, '..', '..', '..', 'packages', 'db', 'migrations');
/** ROL-36 (Z-2): from 0054 on, a migration that changes tenant_member_roles must call the audit helper of 0054. */
const FIRST_CHECKED = 54;

/** Does a migration's SQL change member roles (a write to tenant_member_roles; comments are not SQL)? */
export function changesMemberRoles(sql: string): boolean {
  const code = sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  return /\b(insert\s+into|merge\s+into|update|delete\s+from|truncate(\s+table)?)\s+(only\s+)?("?public"?\.)?"?tenant_member_roles"?(?![A-Za-z0-9_])/i.test(code);
}
export function callsSystemAudit(sql: string): boolean {
  const code = sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  return /\bsystem_role_change_audit\s*\(/i.test(code);
}

describe('a migration that changes member roles audits it (ROL-36, Z-2)', () => {
  it('every migration from 0054 on that writes tenant_member_roles calls system_role_change_audit', () => {
    const offenders = readdirSync(MIGRATIONS)
      .filter((f) => /^\d{4}_.+\.sql$/.test(f) && Number(f.slice(0, 4)) >= FIRST_CHECKED)
      .filter((f) => {
        const sql = readFileSync(path.join(MIGRATIONS, f), 'utf8');
        return changesMemberRoles(sql) && !callsSystemAudit(sql);
      });
    expect(offenders).toEqual([]);
  });

  it('the check itself: it sees a write and a call, and ignores comments', () => {
    expect(changesMemberRoles('INSERT INTO tenant_member_roles (a) SELECT 1;')).toBe(true);
    expect(changesMemberRoles('delete from public.tenant_member_roles where x;')).toBe(true);
    expect(changesMemberRoles('UPDATE tenant_member_roles SET role_id = 1;')).toBe(true);
    expect(changesMemberRoles('-- INSERT INTO tenant_member_roles\nSELECT 1;')).toBe(false);
    expect(changesMemberRoles('/* DELETE FROM tenant_member_roles */ SELECT 1;')).toBe(false);
    expect(changesMemberRoles('MERGE INTO tenant_member_roles t USING x ON true WHEN MATCHED THEN DELETE;')).toBe(true);
    expect(changesMemberRoles('DELETE FROM ONLY public."tenant_member_roles" WHERE x;')).toBe(true);
    expect(changesMemberRoles('TRUNCATE TABLE tenant_member_roles;')).toBe(true);
    expect(changesMemberRoles('UPDATE tenant_member_roles_archive SET a = 1;')).toBe(false);
    expect(changesMemberRoles('SELECT * FROM tenant_member_roles;')).toBe(false);
    expect(callsSystemAudit('PERFORM system_role_change_audit(a, b);')).toBe(true);
    expect(callsSystemAudit('-- system_role_change_audit(\nSELECT 1;')).toBe(false);
  });

  it('0054 itself writes tenant_member_roles (through platform_provision_tenant) and calls the helper, so the rule holds for the file that defines it', () => {
    const sql = readFileSync(path.join(MIGRATIONS, '0054_system_role_change_audit.sql'), 'utf8');
    expect(changesMemberRoles(sql)).toBe(true);
    expect(callsSystemAudit(sql)).toBe(true);
  });
});
