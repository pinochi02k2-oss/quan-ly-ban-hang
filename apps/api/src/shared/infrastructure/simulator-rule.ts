import type { AppConfig } from '../../config';

/**
 * What staging may simulate until a sandbox exists (Founder Decision 2027-01-01, Q12 of Phase 13; ADR-010). A simulated key service (`kms`)
 * and a simulated anchor store (`audit-anchor`) are not in it. A new port is refused until somebody adds it here.
 */
const SIMULATED_ON_STAGING: ReadonlySet<string> = new Set(['carrier', 'webhook_source', 'messaging', 'ai']);

/** `APP_ENV` and the label of the database do not say the same. */
export class EnvironmentMismatch extends Error {
  constructor(appEnv: string, label: string | undefined) {
    super(`APP_ENV is "${appEnv}", but the database ${label === undefined ? 'has no label' : `is labelled "${label}"`} (deployment_environment). Nothing was started.`);
    this.name = 'EnvironmentMismatch';
  }
}

/**
 * The only place that answers "may this port be simulated here?" (ADR-010). Nobody can have one without the check: the constructor is
 * private, and `of` compares the setting with the label of the database. Without `APP_ENV` the label is not read, and `NODE_ENV=production`
 * refuses every simulator.
 */
export class SimulatorRule {
  private constructor(private readonly allowed: ReadonlySet<string> | 'every') {}

  static async of(config: Pick<AppConfig, 'NODE_ENV' | 'APP_ENV'>, readLabel: () => Promise<string | undefined>): Promise<SimulatorRule> {
    if (config.APP_ENV === undefined) return new SimulatorRule(config.NODE_ENV === 'production' ? new Set() : 'every');
    const label = await readLabel();
    if (label !== config.APP_ENV) throw new EnvironmentMismatch(config.APP_ENV, label);
    return new SimulatorRule(config.APP_ENV === 'staging' ? SIMULATED_ON_STAGING : new Set());
  }

  allows(port: string): boolean {
    return this.allowed === 'every' || this.allowed.has(port);
  }
}
