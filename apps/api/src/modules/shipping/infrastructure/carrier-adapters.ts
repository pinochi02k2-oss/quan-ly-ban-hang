import type { TransactionRunner } from '../../../shared/application/transaction';
import type { SimulatorRule } from '../../../shared/infrastructure/simulator-rule';
import { CarrierAdapters, type CarrierAdapter, type ShippingAccountRow } from '../application/ports';
import { SimulatedCarrier } from './simulated-carrier';

/**
 * Adapters bound here. No real carrier adapter exists yet (honesty rule: one is written
 * and bound only with a sandbox account, Phase 8.7). Simulators are never bound in production.
 */
export class BoundCarrierAdapters extends CarrierAdapters {
  private readonly simulators: Map<string, CarrierAdapter>;

  constructor(rule: SimulatorRule, tx: TransactionRunner) {
    super();
    this.simulators = new Map(rule.allows('carrier') ? (['GHN', 'GHTK'] as const).map((c) => [c, new SimulatedCarrier(c, tx)]) : []);
  }

  for(account: Pick<ShippingAccountRow, 'carrierCode' | 'isSimulated'>): CarrierAdapter | undefined {
    return account.isSimulated ? this.simulators.get(account.carrierCode) : undefined;
  }

  bound(): CarrierAdapter[] {
    return [...this.simulators.values()];
  }
}
