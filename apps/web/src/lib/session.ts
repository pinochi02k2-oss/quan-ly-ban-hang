import 'server-only';
import { cookies, headers as incoming } from 'next/headers';
import type { paths } from './api-types';
import { visitorHeaders } from './visitor';

/**
 * Server-side session for the BFF (ADR-006). Tokens live only in httpOnly, SameSite=Strict cookies;
 * browser JavaScript never sees them. All data comes from the REST API; the web app has no
 * business logic and no database access.
 */
export const API_URL = process.env.LSC_API_URL ?? 'http://localhost:3000/api/v1';

export const COOKIE = { access: 'lsc_at', refresh: 'lsc_rt', shop: 'lsc_shop' } as const;

const secure = process.env.NODE_ENV === 'production';
export const cookieOptions = (maxAgeSeconds: number) => ({ httpOnly: true, secure, sameSite: 'strict' as const, path: '/', maxAge: maxAgeSeconds });

export type ApiPath = keyof paths;

export interface ApiResult<T> {
  status: number;
  body: T;
}

/** Calls the API with the session token (and, for operators, the selected shop as X-Tenant-Id). */
export async function api<T>(path: ApiPath | `${ApiPath}?${string}`, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<ApiResult<T>> {
  const res = await apiRaw(path, init);
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

/** The raw API response (e.g. file bytes), with the same session headers as `api`. */
export async function apiRaw(
  path: ApiPath | `${ApiPath}?${string}`,
  init: { method?: string; body?: unknown; headers?: Record<string, string>; accept?: string } = {},
): Promise<Response> {
  const jar = await cookies();
  const token = jar.get(COOKIE.access)?.value;
  const shop = jar.get(COOKIE.shop)?.value;
  const headers: Record<string, string> = { Accept: init.accept ?? 'application/json', ...init.headers, ...visitorHeaders(await incoming()) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (shop) headers['X-Tenant-Id'] = shop;
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(`${API_URL}${String(path).replace(/^\/api\/v1/, '')}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: 'no-store',
  });
}

export interface Me {
  userId: string;
  email: string;
  displayName: string;
  totpEnabled: boolean;
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
  scope: 'full' | 'mfa_enroll';
  permissions: string[];
}
