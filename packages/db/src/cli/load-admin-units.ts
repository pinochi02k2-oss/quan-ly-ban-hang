import { loadAdminUnits } from '../admin-units.ts';

const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) {
  console.error('DATABASE_ADMIN_URL must be set (see .env.example).');
  process.exit(1);
}

const r = await loadAdminUnits(adminUrl);
console.log(`${r.loaded ? 'Loaded' : 'Already loaded'} administrative units ${r.version}: ${r.provinces} provinces, ${r.wards} wards (active).`);
