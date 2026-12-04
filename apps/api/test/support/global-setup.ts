import type { TestProject } from 'vitest/node';
import { providerOf, setupWith } from './setup-core';

/**
 * The global setup of the default, load and concurrency configurations: a fresh database on a disposable PostgreSQL
 * 16.16 made by the provider of this platform (Windows: the server of .local/pg16; Linux: the Docker container), and
 * migrated up to the migration before the held one. Everything it does is in setup-core.ts, shared with
 * global-setup-docker.ts, which always uses Docker.
 */
export default function setup(project: TestProject) {
  return setupWith(project, providerOf(process.platform));
}
