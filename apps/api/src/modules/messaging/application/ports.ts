import type { Tx } from "../../../shared/application/transaction";

export type MessagePurpose = "ORDER_UPDATES" | "MARKETING";
export type TemplateRisk = "LOW" | "NORMAL";
export type ContactChannel = "MESSENGER" | "ZALO" | "SMS" | "PHONE" | "EMAIL";
/** CLIPBOARD: staff paste the text into their own app (a person always sends). SIMULATED: the test channel. */
export type Delivery = "CLIPBOARD" | "SIMULATED";
export type MessageStatus = "DRAFT" | "SENT" | "REFUSED" | "CANCELLED";
export type RefusalReason = "NO_CONSENT" | "CONSENT_WITHDRAWN";

export interface TemplateRow {
  id: string;
  key: string;
  version: number;
  purpose: MessagePurpose;
  risk: TemplateRisk;
  body: string;
  variables: string[];
  status: "ACTIVE" | "ARCHIVED";
  createdBy: string;
  createdAt: Date;
}

export interface MessageRow {
  id: string;
  customerId: string;
  orderId: string | null;
  templateId: string;
  purpose: MessagePurpose;
  contactChannel: ContactChannel;
  delivery: Delivery;
  bodyEnc: string;
  aiDrafted: boolean;
  aiRequestId: string | null;
  status: MessageStatus;
  draftedBy: string | null;
  sentBy: string | null;
  sentAutomatically: boolean;
  refusalReason: RefusalReason | null;
  isSimulated: boolean;
  createdAt: Date;
  decidedAt: Date | null;
}

export abstract class MessagingRepository {
  /** Archives the active version of the key (if any) and inserts the next version as ACTIVE. */
  abstract insertTemplateVersion(
    tx: Tx,
    p: {
      tenantId: string;
      key: string;
      purpose: MessagePurpose;
      risk: TemplateRisk;
      body: string;
      variables: string[];
      createdBy: string;
    },
  ): Promise<{ id: string; version: number }>;
  abstract activeTemplate(
    tx: Tx,
    key: string,
  ): Promise<TemplateRow | undefined>;
  abstract getTemplate(tx: Tx, id: string): Promise<TemplateRow | undefined>;
  abstract listTemplates(
    tx: Tx,
    p: { includeArchived: boolean },
  ): Promise<TemplateRow[]>;
  abstract insertMessage(
    tx: Tx,
    p: Omit<
      MessageRow,
      | "id"
      | "status"
      | "sentBy"
      | "sentAutomatically"
      | "refusalReason"
      | "isSimulated"
      | "createdAt"
      | "decidedAt"
    > & { tenantId: string },
  ): Promise<string>;
  abstract getMessage(
    tx: Tx,
    id: string,
    lock?: boolean,
  ): Promise<MessageRow | undefined>;
  abstract decideMessage(
    tx: Tx,
    id: string,
    p: {
      status: "SENT" | "REFUSED" | "CANCELLED";
      sentBy: string | null;
      sentAutomatically: boolean;
      refusalReason: RefusalReason | null;
    },
  ): Promise<void>;
  abstract listMessages(
    tx: Tx,
    p: { customerId: string | null; limit: number },
  ): Promise<MessageRow[]>;
  abstract shopName(tx: Tx, tenantId: string): Promise<string>;
}

/**
 * An automatic delivery channel (ADR-010). Only the simulator exists: no messaging account is connected
 * (INTEGRATION_SPECIFICATION §7), and the simulator is never bound in production.
 */
export abstract class MessageChannel {
  abstract readonly name: string;
  abstract readonly simulated: boolean;
  abstract deliver(p: {
    tenantId: string;
    messageId: string;
    contactChannel: ContactChannel;
    text: string;
  }): Promise<void>;
}

export abstract class MessageChannels {
  /** The channel for a delivery, or undefined when none is bound in this environment. */
  abstract forDelivery(delivery: Delivery): MessageChannel | undefined;
}
