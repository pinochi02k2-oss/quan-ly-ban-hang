import type { SimulatorRule } from './simulator-rule';

/**
 * Registry of external-provider adapters (ADR-010). Every binding states whether it is a
 * simulator. Nothing starts with a simulator that `SimulatorRule` refuses: in production that is every one (SIM-01),
 * on staging all but four kinds (SIM-06). The database additionally rejects simulated rows in production (SIM-02).
 */
export interface AdapterBinding {
  /** Port name, e.g. "carrier", "comment_source", "ai". */
  port: string;
  /** Provider key matching integration_readiness.provider, e.g. "ghn". */
  provider: string;
  simulated: boolean;
}

export class SimulatorInProductionError extends Error {
  constructor(bindings: AdapterBinding[]) {
    super(`Refusing to start with simulated adapters: ${bindings.map((b) => `${b.port}:${b.provider}`).join(', ')}`);
    this.name = 'SimulatorInProductionError';
  }
}

export class AdapterRegistry {
  private readonly bindings: AdapterBinding[] = [];

  register(binding: AdapterBinding): void {
    if (this.bindings.some((b) => b.port === binding.port && b.provider === binding.provider)) {
      throw new Error(`adapter already registered: ${binding.port}:${binding.provider}`);
    }
    this.bindings.push(binding);
  }

  list(): readonly AdapterBinding[] {
    return this.bindings;
  }

  /** Call at boot. Throws if a simulator is bound that may not be simulated here. */
  assertSafeFor(rule: SimulatorRule): void {
    const refused = this.bindings.filter((b) => b.simulated && !rule.allows(b.port));
    if (refused.length) throw new SimulatorInProductionError(refused);
  }
}
