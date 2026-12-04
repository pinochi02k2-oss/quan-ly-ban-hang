/**
 * Registry of external-provider adapters (ADR-010). Every binding states whether it is a
 * simulator. Production refuses to start with any simulator bound (SIM-01); the database
 * additionally rejects simulated rows in production (SIM-02).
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
    super(`Refusing to start in production with simulated adapters: ${bindings.map((b) => `${b.port}:${b.provider}`).join(', ')}`);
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

  /** Call at boot. Throws in production if any simulator is bound. */
  assertSafeFor(environment: string): void {
    const simulated = this.bindings.filter((b) => b.simulated);
    if (environment === 'production' && simulated.length) throw new SimulatorInProductionError(simulated);
  }
}
