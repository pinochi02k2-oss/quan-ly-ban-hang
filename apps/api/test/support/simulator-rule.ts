import type { AppConfig } from '../../src/config';
import { SimulatorRule } from '../../src/shared/infrastructure/simulator-rule';

/** The rule of a process without APP_ENV. It never asks for the label of the database. */
export const ruleFor = (environment: AppConfig['NODE_ENV']): Promise<SimulatorRule> =>
  SimulatorRule.of({ NODE_ENV: environment }, () => Promise.reject(new Error('the label was read')));
