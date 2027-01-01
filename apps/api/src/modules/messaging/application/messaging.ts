import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { conflict, invalid, notFound } from '../../../shared/application/errors';
import { PiiCipher } from '../../../shared/application/pii';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { holdCustomer } from '../../customers/application/hold-customer';
import { CustomerRepository } from '../../customers/application/ports';
import { ProposeWithAi } from '../../ai/application/ai';
import { OrderService } from '../../orders/application/order-service';
import { Outbox } from '../../outbox/application/outbox.port';
import { PolicyReader } from '../../policies/application/policies';
import { checkTemplate, consentAllows, formatVnd, render, sameVariables, variablesOf, type Variable } from '../domain/templates';
import {
  MessageChannels,
  MessagingRepository,
  type ContactChannel,
  type Delivery,
  type MessagePurpose,
  type MessageRow,
  type RefusalReason,
  type TemplateRisk,
  type TemplateRow,
} from './ports';

export interface TemplateView {
  id: string;
  key: string;
  version: number;
  purpose: MessagePurpose;
  risk: TemplateRisk;
  body: string;
  variables: string[];
  status: 'ACTIVE' | 'ARCHIVED';
  createdAt: Date;
}

export interface MessageView {
  id: string;
  customerId: string;
  orderId: string | null;
  templateId: string;
  purpose: MessagePurpose;
  contactChannel: ContactChannel;
  delivery: Delivery;
  text: string;
  aiDrafted: boolean;
  status: MessageRow['status'];
  sentBy: string | null;
  sentAutomatically: boolean;
  refusalReason: RefusalReason | null;
  isSimulated: boolean;
  createdAt: Date;
  decidedAt: Date | null;
}

const templateView = (r: TemplateRow): TemplateView => ({
  id: r.id,
  key: r.key,
  version: r.version,
  purpose: r.purpose,
  risk: r.risk,
  body: r.body,
  variables: r.variables,
  status: r.status,
  createdAt: r.createdAt,
});

/** Reads and opens messages (the text is personal data, sealed as 'message.body'). */
@Injectable()
export class MessageReader {
  constructor(
    private readonly repo: MessagingRepository,
    private readonly pii: PiiCipher,
  ) {}

  view(tenantId: string, m: MessageRow): MessageView {
    return {
      id: m.id,
      customerId: m.customerId,
      orderId: m.orderId,
      templateId: m.templateId,
      purpose: m.purpose,
      contactChannel: m.contactChannel,
      delivery: m.delivery,
      text: this.pii.open(tenantId, 'message.body', m.bodyEnc),
      aiDrafted: m.aiDrafted,
      status: m.status,
      sentBy: m.sentBy,
      sentAutomatically: m.sentAutomatically,
      refusalReason: m.refusalReason,
      isSimulated: m.isSimulated,
      createdAt: m.createdAt,
      decidedAt: m.decidedAt,
    };
  }

  async get(t: Tx, tenantId: string, id: string): Promise<MessageView> {
    const m = await this.repo.getMessage(t, id);
    if (!m) throw notFound();
    return this.view(tenantId, m);
  }
}

/**
 * Drafting and sending (AUTOMATION_WORKFLOWS §7). Shared by the person's path and the automatic one so the
 * same rendering and the same consent check apply to both.
 */
@Injectable()
export class MessageComposer {
  constructor(
    private readonly repo: MessagingRepository,
    private readonly customers: CustomerRepository,
    private readonly orders: OrderService,
    private readonly pii: PiiCipher,
    private readonly channels: MessageChannels,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  /** The variable values for a customer (and order). Only what the template uses is looked up. */
  async values(t: Tx, tenantId: string, body: string, customerId: string, orderId: string | null): Promise<Partial<Record<Variable, string>>> {
    await holdCustomer(this.customers, t, customerId);
    const customer = await this.customers.getCustomer(t, customerId);
    if (!customer) throw notFound();
    const used = variablesOf(body);
    const v: Partial<Record<Variable, string>> = {
      ten_khach: customer.displayName,
    };
    if (used.includes('ten_shop')) v.ten_shop = await this.repo.shopName(t, tenantId);
    if (orderId) {
      const order = await this.orders.view(t, { tenantId }, orderId);
      if (!order) throw notFound();
      if (order.customerId !== customerId) throw invalid('ORDER_NOT_OF_CUSTOMER', { orderId });
      v.ma_don = order.id.slice(0, 8).toUpperCase();
      // The money comes from the order's calculator output (FINANCIAL §4), never computed here.
      v.tien_cod = formatVnd(order.financial.finalCod.toString());
    }
    return v;
  }

  async draft(
    t: Tx,
    tenantId: string,
    p: {
      template: TemplateRow;
      body: string;
      customerId: string;
      orderId: string | null;
      contactChannel: ContactChannel;
      delivery: Delivery;
      aiRequestId: string | null;
      draftedBy: string | null;
    },
  ): Promise<string> {
    if (p.delivery !== 'CLIPBOARD' && !this.channels.forDelivery(p.delivery)) throw conflict('CHANNEL_UNAVAILABLE', { delivery: p.delivery });
    const rendered = render(p.body, await this.values(t, tenantId, p.body, p.customerId, p.orderId));
    if (!rendered.ok) throw invalid(rendered.code, { variables: rendered.detail });
    const id = await this.repo.insertMessage(t, {
      tenantId,
      customerId: p.customerId,
      orderId: p.orderId,
      templateId: p.template.id,
      purpose: p.template.purpose,
      contactChannel: p.contactChannel,
      delivery: p.delivery,
      bodyEnc: this.pii.seal(tenantId, 'message.body', rendered.text),
      aiDrafted: p.aiRequestId !== null,
      aiRequestId: p.aiRequestId,
      draftedBy: p.draftedBy,
    });
    await this.audit.record(t, {
      tenantId,
      actorUserId: p.draftedBy,
      action: 'message.drafted',
      entityType: 'message',
      entityId: id,
      data: {
        templateId: p.template.id,
        templateKey: p.template.key,
        templateVersion: p.template.version,
        customerId: p.customerId,
        orderId: p.orderId,
        contactChannel: p.contactChannel,
        delivery: p.delivery,
        aiDrafted: p.aiRequestId !== null,
        ...(p.draftedBy ? {} : { actor: 'system:messaging' }),
      },
    });
    return id;
  }

  /**
   * Checks consent at the moment of sending (the latest record for the purpose and channel wins) and either
   * refuses — recorded, not thrown, so the refusal stays on file — or sends. The caller holds the customer `alone`, so the consent stays
   * as it is read until the message is stored (LOR-06).
   */
  async send(t: Tx, tenantId: string, m: MessageRow, by: { userId: string } | 'automatic'): Promise<void> {
    if (m.status !== 'DRAFT') throw conflict('MESSAGE_ALREADY_DECIDED', { status: m.status });
    if (m.redactedAt) throw conflict('MESSAGE_REDACTED'); // only a marker is left, and the buyer would get that
    const consents = await this.customers.consentsFor(t, m.customerId);
    const actorUserId = by === 'automatic' ? null : by.userId;
    const actorData = by === 'automatic' ? { actor: 'system:messaging' } : {};
    if (!consentAllows(consents, m.purpose, m.contactChannel)) {
      const latest = consents.find((c) => c.purpose === m.purpose && c.channel === m.contactChannel);
      const reason: RefusalReason = latest?.action === 'WITHDRAWN' ? 'CONSENT_WITHDRAWN' : 'NO_CONSENT';
      await this.repo.decideMessage(t, m.id, {
        status: 'REFUSED',
        sentBy: null,
        sentAutomatically: false,
        refusalReason: reason,
      });
      await this.audit.record(t, {
        tenantId,
        actorUserId,
        action: 'message.refused',
        entityType: 'message',
        entityId: m.id,
        data: {
          reason,
          purpose: m.purpose,
          contactChannel: m.contactChannel,
          ...actorData,
        },
      });
      return;
    }
    if (m.delivery !== 'CLIPBOARD') {
      const channel = this.channels.forDelivery(m.delivery);
      if (!channel) throw conflict('CHANNEL_UNAVAILABLE', { delivery: m.delivery });
      await channel.deliver({
        tenantId,
        messageId: m.id,
        contactChannel: m.contactChannel,
        text: this.pii.open(tenantId, 'message.body', m.bodyEnc),
      });
    }
    await this.repo.decideMessage(t, m.id, {
      status: 'SENT',
      sentBy: actorUserId,
      sentAutomatically: by === 'automatic',
      refusalReason: null,
    });
    await this.audit.record(t, {
      tenantId,
      actorUserId,
      action: 'message.sent',
      entityType: 'message',
      entityId: m.id,
      data: {
        delivery: m.delivery,
        contactChannel: m.contactChannel,
        automatic: by === 'automatic',
        ...actorData,
      },
    });
    await this.outbox.enqueue(t, tenantId, 'message.sent', {
      messageId: m.id,
      customerId: m.customerId,
      orderId: m.orderId,
      automatic: by === 'automatic',
    });
  }
}

/** A new version of a template (FR-MSG-1); the previous version is archived, never changed. */
@Injectable()
export class CreateTemplateVersion {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: MessagingRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(
    auth: AuthContext,
    p: {
      key: string;
      purpose: MessagePurpose;
      risk: TemplateRisk;
      body: string;
    },
  ): Promise<TemplateView> {
    const check = checkTemplate(p.body);
    if (!check.ok) throw invalid(check.code, { variables: check.detail });
    if (p.purpose === 'MARKETING' && p.risk === 'LOW') throw invalid('MARKETING_IS_NEVER_LOW_RISK');
    return this.tx.inTenant(auth, async (t) => {
      const { id, version } = await this.repo.insertTemplateVersion(t, {
        tenantId: auth.tenantId,
        key: p.key,
        purpose: p.purpose,
        risk: p.risk,
        body: p.body,
        variables: check.variables,
        createdBy: auth.userId,
      });
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'message_template.created',
        entityType: 'message_template',
        entityId: id,
        data: { key: p.key, version, purpose: p.purpose, risk: p.risk },
      });
      const row = await this.repo.getTemplate(t, id);
      if (!row) throw new Error('template vanished after insert');
      return templateView(row);
    });
  }
}

@Injectable()
export class ListTemplates {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: MessagingRepository,
  ) {}

  execute(auth: AuthContext, includeArchived: boolean): Promise<TemplateView[]> {
    return this.tx.inTenant(auth, async (t) => (await this.repo.listTemplates(t, { includeArchived })).map(templateView));
  }
}

/**
 * A person drafts a message from the active version of a template. With `reword`, the AI rewrites the
 * template text first (its input holds {{variables}} only, never customer data); a draft that adds or drops a
 * variable, or no usable answer, falls back to the template as written. The draft is never sent by itself.
 */
@Injectable()
export class DraftMessage {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: MessagingRepository,
    private readonly composer: MessageComposer,
    private readonly reader: MessageReader,
    private readonly ai: ProposeWithAi,
  ) {}

  execute(
    auth: AuthContext,
    p: {
      templateKey: string;
      customerId: string;
      orderId: string | null;
      contactChannel: ContactChannel;
      delivery: Delivery;
      reword: boolean;
    },
  ): Promise<
    MessageView & {
      aiFallback: 'NONE' | 'NO_USABLE_DRAFT' | 'VARIABLES_CHANGED';
    }
  > {
    return this.tx.inTenant(auth, async (t) => {
      const template = await this.repo.activeTemplate(t, p.templateKey);
      if (!template) throw invalid('TEMPLATE_NOT_FOUND', { key: p.templateKey });
      let body = template.body;
      let aiRequestId: string | null = null;
      let aiFallback: 'NONE' | 'NO_USABLE_DRAFT' | 'VARIABLES_CHANGED' = 'NONE';
      if (p.reword) {
        const proposal = await this.ai.draftMessage(t, auth, {
          templateBody: template.body,
          subject: { type: 'message_template', id: template.id },
        });
        if (proposal.outcome === 'AUTO_ACCEPTED' || proposal.outcome === 'REVIEW') {
          const reworded = proposal.output.body;
          if (checkTemplate(reworded).ok && sameVariables(template.body, reworded)) {
            body = reworded;
            aiRequestId = proposal.requestId;
          } else aiFallback = 'VARIABLES_CHANGED';
        } else aiFallback = 'NO_USABLE_DRAFT';
      }
      const id = await this.composer.draft(t, auth.tenantId, {
        template,
        body,
        customerId: p.customerId,
        orderId: p.orderId,
        contactChannel: p.contactChannel,
        delivery: p.delivery,
        aiRequestId,
        draftedBy: auth.userId,
      });
      return { ...(await this.reader.get(t, auth.tenantId, id)), aiFallback };
    });
  }
}

/** A person sends a draft. Consent is checked now; CLIPBOARD returns the text for the person to paste. */
@Injectable()
export class SendMessage {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: MessagingRepository,
    private readonly composer: MessageComposer,
    private readonly reader: MessageReader,
    private readonly customers: CustomerRepository,
  ) {}

  execute(auth: AuthContext, id: string): Promise<MessageView> {
    return this.tx.inTenant(auth, async (t) => {
      // The customer comes before the message, as in an erasure. A message never changes its customer.
      const found = await this.repo.getMessage(t, id);
      if (found) await this.customers.hold(t, found.customerId, true);
      const m = await this.repo.getMessage(t, id, true);
      if (!m) throw notFound();
      await this.composer.send(t, auth.tenantId, m, { userId: auth.userId });
      return this.reader.get(t, auth.tenantId, id);
    });
  }
}

@Injectable()
export class CancelMessage {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: MessagingRepository,
    private readonly reader: MessageReader,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, id: string): Promise<MessageView> {
    return this.tx.inTenant(auth, async (t) => {
      const m = await this.repo.getMessage(t, id, true);
      if (!m) throw notFound();
      if (m.status !== 'DRAFT') throw conflict('MESSAGE_ALREADY_DECIDED', { status: m.status });
      await this.repo.decideMessage(t, id, {
        status: 'CANCELLED',
        sentBy: null,
        sentAutomatically: false,
        refusalReason: null,
      });
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'message.cancelled',
        entityType: 'message',
        entityId: id,
      });
      return this.reader.get(t, auth.tenantId, id);
    });
  }
}

@Injectable()
export class ListMessages {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: MessagingRepository,
    private readonly reader: MessageReader,
  ) {}

  execute(auth: AuthContext, p: { customerId: string | null; limit: number }): Promise<MessageView[]> {
    return this.tx.inTenant(auth, async (t) => (await this.repo.listMessages(t, p)).map((m) => this.reader.view(auth.tenantId, m)));
  }
}

export type AutoSendOutcome =
  | {
      outcome: 'NOT_ALLOWED';
      reason: 'TEMPLATE_NOT_ALLOWED' | 'TEMPLATE_NOT_LOW_RISK' | 'NO_AUTOMATIC_CHANNEL' | 'TEMPLATE_NOT_FOUND' | 'CUSTOMER_ERASED';
    }
  | { outcome: 'SENT' | 'REFUSED'; messageId: string };

/**
 * Sends without a person (FR-MSG-3), only when all hold: the owner listed the template in the approved
 * `messaging` policy; the template is LOW risk (order updates — marketing never is); the text is the
 * template as written (never AI-drafted; the DB refuses it too); an automatic channel is bound; and the
 * customer's consent for the purpose and channel stands at the moment of sending.
 */
@Injectable()
export class AutoSendMessage {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: MessagingRepository,
    private readonly composer: MessageComposer,
    private readonly channels: MessageChannels,
    private readonly policies: PolicyReader,
    private readonly customers: CustomerRepository,
  ) {}

  execute(
    tenantId: string,
    p: {
      templateKey: string;
      customerId: string;
      orderId: string | null;
      contactChannel: ContactChannel;
    },
  ): Promise<AutoSendOutcome> {
    return this.tx.inTenant({ tenantId }, async (t) => {
      const allowed = (await this.policies.get(t, 'messaging')).value.autoSendTemplates;
      if (!allowed.includes(p.templateKey)) return { outcome: 'NOT_ALLOWED', reason: 'TEMPLATE_NOT_ALLOWED' };
      const template = await this.repo.activeTemplate(t, p.templateKey);
      if (!template) return { outcome: 'NOT_ALLOWED', reason: 'TEMPLATE_NOT_FOUND' };
      if (template.risk !== 'LOW' || template.purpose !== 'ORDER_UPDATES') return { outcome: 'NOT_ALLOWED', reason: 'TEMPLATE_NOT_LOW_RISK' };
      if (!this.channels.forDelivery('SIMULATED')) return { outcome: 'NOT_ALLOWED', reason: 'NO_AUTOMATIC_CHANNEL' };
      if ((await this.customers.hold(t, p.customerId, true))?.erased) return { outcome: 'NOT_ALLOWED', reason: 'CUSTOMER_ERASED' };
      const id = await this.composer.draft(t, tenantId, {
        template,
        body: template.body,
        customerId: p.customerId,
        orderId: p.orderId,
        contactChannel: p.contactChannel,
        delivery: 'SIMULATED',
        aiRequestId: null,
        draftedBy: null,
      });
      const m = await this.repo.getMessage(t, id, true);
      if (!m) throw new Error('message vanished after insert');
      await this.composer.send(t, tenantId, m, 'automatic');
      const after = await this.repo.getMessage(t, id);
      return {
        outcome: after?.status === 'SENT' ? 'SENT' : 'REFUSED',
        messageId: id,
      };
    });
  }
}
