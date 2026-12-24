import 'reflect-metadata';
import { startTracing } from './shared/infrastructure/observability/tracing';
startTracing('lsc-worker');

import { runWorker } from './worker-run';

void runWorker(); // a rejection ends the process with exit code 1
