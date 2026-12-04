import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

/** The bundled dataset (see data/admin-units/README.md). */
export const DEFAULT_ADMIN_UNITS = {
  version: 'vnpd-v5.2.0',
  file: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data/admin-units/vn-admin-units-v5.2.0.json'),
  source: 'github.com/ThangLeQuoc/vietnamese-provinces-database v5.2.0 (GSO catalogue; Decision 19/2025/QD-TTg and later resolutions)',
  license: 'MIT, Copyright (c) 2021 Thang Le Quoc',
} as const;

interface WardIn {
  Code: string;
  FullName: string;
  ProvinceCode: string;
}
interface ProvinceIn {
  Code: string;
  FullName: string;
  Wards: WardIn[];
}

/** Structural checks before anything is written; throws with a precise message. */
export function parseAdminUnits(json: string): { provinces: { code: string; name: string }[]; wards: { code: string; provinceCode: string; name: string }[] } {
  const data: unknown = JSON.parse(json);
  if (!Array.isArray(data) || data.length === 0) throw new Error('admin units: expected a non-empty array of provinces');
  const provinces: { code: string; name: string }[] = [];
  const wards: { code: string; provinceCode: string; name: string }[] = [];
  const seen = new Set<string>();
  for (const p of data as ProvinceIn[]) {
    if (!/^\d{2}$/.test(p.Code) || typeof p.FullName !== 'string' || !Array.isArray(p.Wards)) throw new Error(`admin units: bad province ${JSON.stringify(p.Code)}`);
    provinces.push({ code: p.Code, name: p.FullName.normalize('NFC') });
    for (const w of p.Wards) {
      if (!/^\d{5}$/.test(w.Code) || typeof w.FullName !== 'string') throw new Error(`admin units: bad ward ${JSON.stringify(w.Code)}`);
      if (w.ProvinceCode !== p.Code) throw new Error(`admin units: ward ${w.Code} names province ${w.ProvinceCode} but sits under ${p.Code}`);
      if (seen.has(w.Code)) throw new Error(`admin units: duplicate ward ${w.Code}`);
      seen.add(w.Code);
      wards.push({ code: w.Code, provinceCode: p.Code, name: w.FullName.normalize('NFC') });
    }
  }
  if (new Set(provinces.map((p) => p.code)).size !== provinces.length) throw new Error('admin units: duplicate province code');
  return { provinces, wards };
}

/**
 * Loads a dataset version and makes it the active one (admin connection, one transaction).
 * Idempotent for the same file; refuses a different file under an existing version.
 */
export async function loadAdminUnits(
  adminUrl: string,
  opts: { version: string; file: string; source: string; license: string } = DEFAULT_ADMIN_UNITS,
): Promise<{ version: string; provinces: number; wards: number; loaded: boolean }> {
  const raw = readFileSync(opts.file, 'utf8');
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const { provinces, wards } = parseAdminUnits(raw);
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<{ sha256: string }>('SELECT sha256 FROM admin_unit_datasets WHERE version = $1', [opts.version]);
    let loaded = false;
    if (existing.rows[0]) {
      if (existing.rows[0].sha256 !== sha256) throw new Error(`admin units ${opts.version} already loaded from a different file`);
    } else {
      await client.query('INSERT INTO admin_unit_datasets (version, source, license, sha256, province_count, ward_count) VALUES ($1, $2, $3, $4, $5, $6)', [
        opts.version,
        opts.source,
        opts.license,
        sha256,
        provinces.length,
        wards.length,
      ]);
      await client.query('INSERT INTO admin_provinces (dataset_version, code, full_name) SELECT $1, * FROM unnest($2::text[], $3::text[])', [
        opts.version,
        provinces.map((p) => p.code),
        provinces.map((p) => p.name),
      ]);
      await client.query('INSERT INTO admin_wards (dataset_version, code, province_code, full_name) SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[])', [
        opts.version,
        wards.map((w) => w.code),
        wards.map((w) => w.provinceCode),
        wards.map((w) => w.name),
      ]);
      loaded = true;
    }
    await client.query('UPDATE admin_unit_datasets SET is_active = false WHERE is_active AND version <> $1', [opts.version]);
    await client.query('UPDATE admin_unit_datasets SET is_active = true WHERE version = $1', [opts.version]);
    await client.query('COMMIT');
    return { version: opts.version, provinces: provinces.length, wards: wards.length, loaded };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    await client.end();
  }
}
