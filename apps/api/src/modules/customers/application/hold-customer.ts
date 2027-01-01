import { conflict, notFound } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import type { CustomerRepository } from './ports';

/**
 * Before a flow stores anything of a customer: holds them, so that an erasure waits until this transaction ends, and refuses
 * one who has been erased. It comes before the flow reads the name or an address (unless a version check covers what it
 * read). The database refuses most of this as well (0060); this gives the answer. `alone`: see `CustomerRepository.hold`.
 */
export async function holdCustomer(customers: CustomerRepository, tx: Tx, id: string, opts: { missing?: () => Error; alone?: boolean } = {}): Promise<void> {
  const held = await customers.hold(tx, id, opts.alone);
  if (!held) throw (opts.missing ?? notFound)();
  if (held.erased) throw conflict('CUSTOMER_ERASED');
}
