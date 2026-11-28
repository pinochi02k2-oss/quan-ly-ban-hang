import type { AppConfig } from '../../../config';
import type { TransactionRunner } from '../../../shared/application/transaction';
import { CarrierAdapters, type CarrierAdapter, type ShippingAccountRow } from '../application/ports';
import { SimulatedCarrier } from './simulated-carrier';

/**
 * Adapters bound in an environment. No real carrier adapter exists yet (honesty rule: one is written
 * and bound only with a sandbox account, Phase 8.7). Simulators are never bound in production.
 */
export class BoundCarrierAdapters extends CarrierAdapters {
  private readonly simulators: Map<string, CarrierAdapter>;

  constructor(environment: AppConfig['NODE_ENV'], tx: TransactionRunner) {
    super();
    this.simulators = new Map(environment === 'production' ? [] : (['GHN', 'GHTK'] as const).map((c) => [c, new SimulatedCarrier(c, tx)]));
  }

  for(account: Pick<ShippingAccountRow, 'carrierCode' | 'isSimulated'>): CarrierAdapter | undefined {
    return account.isSimulated ? this.simulators.get(account.carrierCode) : undefined;
  }

  bound(): CarrierAdapter[] {
    return [...this.simulators.values()];
  }
}
