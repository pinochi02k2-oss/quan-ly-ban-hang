import type { AppConfig } from "../../../config";
import {
  MessageChannel,
  MessageChannels,
  type ContactChannel,
  type Delivery,
} from "../application/ports";

/**
 * The simulated delivery channel (ADR-010): it keeps what it was asked to send (tests read it) and sends
 * nothing anywhere. Never bound in production.
 */
export class SimulatedMessageChannel extends MessageChannel {
  readonly name = "simulated";
  readonly simulated = true;
  readonly sent: {
    tenantId: string;
    messageId: string;
    contactChannel: ContactChannel;
    text: string;
  }[] = [];

  deliver(p: {
    tenantId: string;
    messageId: string;
    contactChannel: ContactChannel;
    text: string;
  }): Promise<void> {
    this.sent.push(p);
    return Promise.resolve();
  }
}

/** No real messaging channel is connected (no account, no verified sender: INTEGRATION_SPECIFICATION §7). */
export class BoundMessageChannels extends MessageChannels {
  readonly simulator: SimulatedMessageChannel | undefined;

  constructor(environment: AppConfig["NODE_ENV"]) {
    super();
    this.simulator =
      environment === "production" ? undefined : new SimulatedMessageChannel();
  }

  forDelivery(delivery: Delivery): MessageChannel | undefined {
    return delivery === "SIMULATED" ? this.simulator : undefined;
  }
}
