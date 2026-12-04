/**
 * Setup file of the default configuration: puts the execution barrier of held-barrier.ts in front of every query
 * that a test file of the run sends (ADR-018 D1.5, D8.2). The SQL of 0040 is never to reach a database from a test:
 * a query that carries it is thrown at before any network I/O, and a test that swallowed that error still fails
 * here. Test-only; the barrier is not part of any production API. Setup files run in each worker; global-setup.ts
 * installs the same barrier for the process that creates the database.
 */
import { afterAll, afterEach, beforeAll, expect } from 'vitest';
import { installHeldBarrier, type HeldBarrier } from './held-barrier';

let barrier: HeldBarrier | undefined;

beforeAll(() => {
  barrier = installHeldBarrier();
});

afterEach(() => {
  expect(barrier?.tripped(), 'the execution barrier stopped a query that carried the held migration').toEqual([]);
});

afterAll(() => {
  barrier?.uninstall();
});
