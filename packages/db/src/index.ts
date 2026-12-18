export { APP_ROLE, migrate } from './migrate.ts';
export { provisionRole, resetRolePassword, type ProvisionOptions, type ProvisionOutcome } from './provision.ts';
export { findStaleFunctions } from './stale-functions.ts';
export { migrationStatus, type MigrationStatus } from './status.ts';
export { PREFLIGHT_0041_CHECKS, preflight0041, type PreflightResult } from './preflight-0041.ts';
export { PREFLIGHT_O08_CHECKS, preflightO08, type PreflightO08Result } from './preflight-o08.ts';
export { DEFAULT_ADMIN_UNITS, loadAdminUnits, parseAdminUnits } from './admin-units.ts';
export { startEmbeddedPostgres, type EmbeddedPostgresHandle } from './embedded.ts';
