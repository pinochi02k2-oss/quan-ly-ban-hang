import 'server-only';
import { fillPath } from './format';
import type { ShipTo } from './order-changes';
import { api } from './session';

export interface Place {
  code: string;
  fullName: string;
}

/** The provinces, or the wards of one of them. */
export async function places(province?: string): Promise<Place[]> {
  const r = await api<{ items: Place[] }>(province ? fillPath('/api/v1/admin-units/provinces/{code}/wards', { code: province }) : '/api/v1/admin-units/provinces');
  return r.status === 200 ? r.body.items : [];
}

/** The street, ward and province of each address in one line, or '' for none. A code that the lists do not have shows itself. */
export async function streets(addresses: readonly (Pick<ShipTo, 'line' | 'wardCode' | 'provinceCode'> | null | undefined)[]): Promise<string[]> {
  const codes = [...new Set(addresses.flatMap((a) => (a ? [a.provinceCode] : [])))];
  if (codes.length === 0) return addresses.map(() => '');
  const [provinces, ...wards] = await Promise.all([places(), ...codes.map((c) => places(c))]);
  const name = (list: readonly Place[], code: string) => list.find((p) => p.code === code)?.fullName ?? code;
  return addresses.map((a) => (a ? [a.line, name(wards[codes.indexOf(a.provinceCode)]!, a.wardCode), name(provinces, a.provinceCode)].join(', ') : ''));
}
