import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { loadAdminUnits, migrate, startEmbeddedPostgres } from '@lsc/db';

declare module 'vitest' {
  export interface ProvidedContext {
    adminUrl: string;
    appUrl: string;
  }
}

function withDatabase(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

/**
 * Creates a fresh, fully migrated database for the run. Uses TEST_DATABASE_ADMIN_URL when set
 * (CI service container / Docker); otherwise starts a throwaway embedded PostgreSQL.
 */
export default async function setup(project: TestProject) {
  const appPassword = `test-app-${randomBytes(12).toString('hex')}`;
  const dbName = `lsc_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
  let serverUrl: string;
  let stopServer = async () => {};

  if (process.env.TEST_DATABASE_ADMIN_URL) {
    serverUrl = process.env.TEST_DATABASE_ADMIN_URL;
  } else {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'lsc-pg-'));
    const pgServer = await startEmbeddedPostgres({ dataDir });
    serverUrl = pgServer.adminUrl('postgres');
    stopServer = async () => {
      await pgServer.stop();
      await rm(dataDir, { recursive: true, force: true });
    };
  }

  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();

  const adminUrl = withDatabase(serverUrl, dbName);
  // A reused server (TEST_DATABASE_ADMIN_URL) keeps lsc_app from an earlier run: give it this run's password.
  await migrate(adminUrl, { appPassword, resetAppPassword: true });
  await loadAdminUnits(adminUrl); // the bundled post-2025 dataset (ADDR tests)
  const appUrl = new URL(adminUrl);
  appUrl.username = 'lsc_app';
  appUrl.password = appPassword;

  project.provide('adminUrl', adminUrl);
  project.provide('appUrl', appUrl.toString());

  return async () => {
    if (process.env.TEST_DATABASE_ADMIN_URL) {
      const c = new pg.Client({ connectionString: serverUrl });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await c.end();
    }
    await stopServer();
  };
}
