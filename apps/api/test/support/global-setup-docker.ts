import type { TestProject } from 'vitest/node';
import { setupWith } from './setup-core';

/**
 * The global setup of vitest.docker.config.ts: the same as global-setup.ts, but the server is always the Docker
 * container, whatever the platform. It exists so that the Docker provider can be exercised on a machine whose
 * default provider is the Windows one; the choice is made by the config that names this file, not by a variable.
 */
export default function setup(project: TestProject) {
  return setupWith(project, 'docker');
}
