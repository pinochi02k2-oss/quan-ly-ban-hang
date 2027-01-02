import { SetMetadata, applyDecorators, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Permission } from '../domain/permissions';
import type { AuthContext } from '../domain/auth-context';

export const IS_PUBLIC = 'lsc:public';
export const MFA_ENROLLMENT_ALLOWED = 'lsc:mfaEnrollmentAllowed';
export const REQUIRED_PERMISSIONS = 'lsc:requiredPermissions';
export const TENANT_SCOPE = 'lsc:tenantScope';

/** Entity kinds that cross-tenant tests know how to look up in another tenant. */
export type TenantEntityKind = 'membership' | 'role' | 'service_authorization' | 'product' | 'variant' | 'customer' | 'address' | 'order' | 'order_item' | 'payment' | 'social_account' | 'livestream' | 'review_item' | 'reconciliation_run' | 'reconciliation_item' | 'policy_version' | 'export_batch' | 'export_version' | 'export_file' | 'notification' | 'shipping_account' | 'shipment' | 'shipment_exception' | 'cod_exception' | 'cod_remittance' | 'ai_review' | 'message' | 'shipment_followup' | 'carrier_result' | 'order_change_request';

/**
 * Every route must declare how it is tenant-scoped. The cross-tenant test suite reads this
 * metadata from the live route table and fails the build for any undeclared route.
 */
export type TenantScopeMeta =
  | { kind: 'public' }
  | { kind: 'self' }
  | { kind: 'collection' }
  /** Creates a new entity in the caller's own tenant (tenant taken from the token). */
  | { kind: 'create' }
  /** Central Operations / platform route: acts across tenants; covered by dedicated OPS tests. */
  | { kind: 'platform' }
  | { kind: 'resource'; entity: TenantEntityKind; exampleBody?: unknown; exampleHeaders?: Record<string, string> };

export const Public = () =>
  applyDecorators(SetMetadata(IS_PUBLIC, true), SetMetadata(TENANT_SCOPE, { kind: 'public' } satisfies TenantScopeMeta));

/** Operates only on the caller's own identity/session. */
export const SelfScoped = () => SetMetadata(TENANT_SCOPE, { kind: 'self' } satisfies TenantScopeMeta);

/** Lists data of the caller's tenant. */
export const TenantCollection = () => SetMetadata(TENANT_SCOPE, { kind: 'collection' } satisfies TenantScopeMeta);

/** Addresses one tenant entity by the `:id` route parameter. */
export const TenantCreate = () => SetMetadata(TENANT_SCOPE, { kind: 'create' } satisfies TenantScopeMeta);

export const PlatformScoped = () => SetMetadata(TENANT_SCOPE, { kind: 'platform' } satisfies TenantScopeMeta);

export const TenantResource = (entity: TenantEntityKind, opts: { exampleBody?: unknown; exampleHeaders?: Record<string, string> } = {}) =>
  SetMetadata(TENANT_SCOPE, { kind: 'resource', entity, exampleBody: opts.exampleBody, exampleHeaders: opts.exampleHeaders } satisfies TenantScopeMeta);

export const RequirePermission = (...permissions: Permission[]) => SetMetadata(REQUIRED_PERMISSIONS, permissions);

/** Reachable with the restricted token issued to privileged users who have not enrolled 2FA yet. */
export const MfaEnrollmentAllowed = () => SetMetadata(MFA_ENROLLMENT_ALLOWED, true);

export const Auth = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthContext | undefined =>
  ctx.switchToHttp().getRequest<{ auth?: AuthContext }>().auth,
);
