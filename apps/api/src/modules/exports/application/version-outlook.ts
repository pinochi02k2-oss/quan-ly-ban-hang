import { Injectable } from '@nestjs/common';
import type { Tx } from '../../../shared/application/transaction';
import { ExportRepository } from './ports';

export interface Outlook {
  /**
   * How an order that changes now gets into an export version. AT_THE_END: with the first one, when the livestream has ended. BY_ITSELF: LSC
   * makes the next one at once. ON_REQUEST: the last one was sent, so somebody has to ask for the next one. BEING_SENT: this order is
   * approved, and the sending that runs has not come to it yet; a change takes it out, and then it is as with ON_REQUEST. NEVER: the order
   * has no livestream, and LSC cannot send it.
   */
  next: 'AT_THE_END' | 'BY_ITSELF' | 'ON_REQUEST' | 'BEING_SENT' | 'NEVER';
  /** Orders of the livestream that are approved and whose sending has not begun. A change of any order of the livestream ends their approval, so there are none right after one. */
  approved: number;
}

/** What a change of an order does to the export versions of its livestream, for the screens. */
@Injectable()
export class VersionOutlook {
  constructor(private readonly repo: ExportRepository) {}

  async of(tx: Tx, order: { id: string; livestreamId: string | null }): Promise<Outlook> {
    if (order.livestreamId === null) return { next: 'NEVER', approved: 0 };
    const { ended, versions, open, inTheMaking, approved, beingSent } = await this.repo.versionsNow(tx, order.livestreamId, order.id);
    if (beingSent) return { next: 'BEING_SENT', approved };
    if (open || inTheMaking) return { next: 'BY_ITSELF', approved };
    if (versions > 0) return { next: 'ON_REQUEST', approved: 0 };
    return { next: ended ? 'BY_ITSELF' : 'AT_THE_END', approved: 0 };
  }
}
