/**
 * Generates docs/api/openapi.json from the code (ADR-007). No database connection is made.
 *   npm run openapi            write the file
 *   npm run openapi -- --check exit 1 if the committed file is out of date (CI drift check)
 */
import 'reflect-metadata';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { configureApp } from '../bootstrap';
import { loadConfig } from '../config';
import { buildOpenApiDocument } from '../shared/interface/openapi';

export const OPENAPI_FILE = path.resolve(__dirname, '../../../../docs/api/openapi.json');

export async function generateOpenApiJson(): Promise<string> {
  const config = loadConfig({
    NODE_ENV: 'development',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://openapi-generation@invalid/none', // pool is lazy; never connected
    JWT_SECRET: 'x'.repeat(32),
    TOTP_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
    PII_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
    PII_HMAC_KEY: Buffer.alloc(32, 2).toString('base64'),
    CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
  });
  const app = configureApp(await NestFactory.create(AppModule.register(config), { logger: false }));
  try {
    return `${JSON.stringify(buildOpenApiDocument(app), null, 2)}\n`;
  } finally {
    await app.close();
  }
}

async function main() {
  const json = await generateOpenApiJson();
  if (process.argv.includes('--check')) {
    const current = (() => {
      try {
        return readFileSync(OPENAPI_FILE, 'utf8');
      } catch {
        return '';
      }
    })();
    if (current !== json) {
      console.error('docs/api/openapi.json is out of date. Run: npm run openapi');
      process.exit(1);
    }
    console.log('OpenAPI document is up to date.');
    return;
  }
  mkdirSync(path.dirname(OPENAPI_FILE), { recursive: true });
  writeFileSync(OPENAPI_FILE, json);
  console.log(`Wrote ${OPENAPI_FILE}`);
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
