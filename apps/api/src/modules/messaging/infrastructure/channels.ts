import type { SimulatorRule } from '../../../shared/infrastructure/simulator-rule';
import { MessageChannel, MessageChannels, type ContactChannel, type Delivery } from '../application/ports';

/** How many texts the simulated channel keeps. On staging its process runs for weeks. */
const KEPT = 100;

/**
 * The simulated delivery channel (ADR-010): it keeps the last texts that it was asked to send (tests read them) and sends
 * nothing anywhere. Never bound in production.
 */
export class SimulatedMessageChannel extends MessageChannel {
  readonly name = 'simulated';
  readonly simulated = true;
  readonly sent: {
    tenantId: string;
    messageId: string;
    contactChannel: ContactChannel;
    text: string;
  }[] = [];

  deliver(p: { tenantId: string; messageId: string; contactChannel: ContactChannel; text: string }): Promise<void> {
    this.sent.push(p);
    if (this.sent.length > KEPT) this.sent.shift();
    return Promise.resolve();
  }
}

/** No real messaging channel is connected (no account, no verified sender: INTEGRATION_SPECIFICATION §7). */
export class BoundMessageChannels extends MessageChannels {
  readonly simulator: SimulatedMessageChannel | undefined;

  constructor(rule: SimulatorRule) {
    super();
    this.simulator = rule.allows('messaging') ? new SimulatedMessageChannel() : undefined;
  }

  forDelivery(delivery: Delivery): MessageChannel | undefined {
    return delivery === 'SIMULATED' ? this.simulator : undefined;
  }
}
