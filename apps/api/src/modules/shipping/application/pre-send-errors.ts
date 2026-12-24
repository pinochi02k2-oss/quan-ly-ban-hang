import type { Tx } from '../../../shared/application/transaction';
import type { CarrierAdapters, CarrierResultRow, ShippingAccountRepository } from './ports';

/**
 * The errors that the adapter of the row's own account declares as raised before the carrier was reached (W-1), for the
 * evidence rule C-2 of ADR-016. None when the row has no account, or its adapter is unknown.
 */
export async function preSendErrorsOf(t: Tx, row: Pick<CarrierResultRow, 'shippingAccountId'>, accounts: ShippingAccountRepository, adapters: CarrierAdapters): Promise<readonly string[]> {
  const account = row.shippingAccountId === null ? undefined : await accounts.get(t, row.shippingAccountId);
  return (account && adapters.for(account)?.capabilities.preSendErrors) ?? [];
}
