import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { z } from "zod";
import type { AuthContext } from "../../../../shared/domain/auth-context";
import {
  Auth,
  RequirePermission,
  TenantCollection,
  TenantResource,
} from "../../../../shared/interface/decorators";
import { ApiProblems, ApiZodBody } from "../../../../shared/interface/openapi";
import { parseInput } from "../../../../shared/interface/validation";
import {
  CancelMessage,
  CreateTemplateVersion,
  DraftMessage,
  ListMessages,
  ListTemplates,
  SendMessage,
} from "../../application/messaging";

const templateBody = z
  .object({
    key: z.string().regex(/^[a-z0-9_]{2,40}$/),
    purpose: z.enum(["ORDER_UPDATES", "MARKETING"]),
    risk: z.enum(["LOW", "NORMAL"]),
    body: z.string().trim().min(1).max(2000),
  })
  .strict();
const templatesQuery = z.object({
  archived: z.enum(["true", "false"]).default("false"),
});
const draftBody = z
  .object({
    templateKey: z.string().regex(/^[a-z0-9_]{2,40}$/),
    customerId: z.string().uuid(),
    orderId: z.string().uuid().optional(),
    contactChannel: z.enum(["MESSENGER", "ZALO", "SMS", "PHONE", "EMAIL"]),
    delivery: z.enum(["CLIPBOARD", "SIMULATED"]).default("CLIPBOARD"),
    reword: z.boolean().default(false),
  })
  .strict();
const messagesQuery = z.object({
  customerId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Customer messaging (FR-MSG-1..3). No real channel: CLIPBOARD (a person pastes it) and SIMULATED. */
@ApiTags("messaging")
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class MessagingController {
  constructor(
    private readonly createTemplate: CreateTemplateVersion,
    private readonly templates: ListTemplates,
    private readonly drafts: DraftMessage,
    private readonly sender: SendMessage,
    private readonly canceller: CancelMessage,
    private readonly messages: ListMessages,
  ) {}

  @Get("message-templates")
  @TenantCollection()
  @RequirePermission("messaging.send")
  async listTemplates(@Auth() auth: AuthContext, @Query() query: unknown) {
    return {
      items: await this.templates.execute(
        auth,
        parseInput(templatesQuery, query).archived === "true",
      ),
    };
  }

  /** A new version of the template key (the previous one is archived). 400 UNKNOWN_VARIABLE / MARKETING_IS_NEVER_LOW_RISK. */
  @Post("message-templates")
  @ApiZodBody(templateBody)
  @TenantCollection()
  @RequirePermission("tenant.settings_manage")
  create(@Auth() auth: AuthContext, @Body() body: unknown) {
    return this.createTemplate.execute(auth, parseInput(templateBody, body));
  }

  @Get("messages")
  @TenantCollection()
  @RequirePermission("messaging.send")
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    const q = parseInput(messagesQuery, query);
    return {
      items: await this.messages.execute(auth, {
        customerId: q.customerId ?? null,
        limit: q.limit,
      }),
    };
  }

  /** Drafts a message from a template (optionally reworded by the AI). Nothing is sent. 400 TEMPLATE_NOT_FOUND / MISSING_VALUE / ORDER_NOT_OF_CUSTOMER; 409 CHANNEL_UNAVAILABLE. */
  @Post("messages")
  @ApiZodBody(draftBody)
  @TenantCollection()
  @RequirePermission("messaging.send")
  draft(@Auth() auth: AuthContext, @Body() body: unknown) {
    const b = parseInput(draftBody, body);
    return this.drafts.execute(auth, { ...b, orderId: b.orderId ?? null });
  }

  /** Sends a draft after checking consent now: status SENT, or REFUSED with NO_CONSENT / CONSENT_WITHDRAWN. 409 MESSAGE_ALREADY_DECIDED. */
  @Post("messages/:id/send")
  @HttpCode(200)
  @TenantResource("message")
  @RequirePermission("messaging.send")
  send(@Auth() auth: AuthContext, @Param("id", ParseUUIDPipe) id: string) {
    return this.sender.execute(auth, id);
  }

  @Post("messages/:id/cancel")
  @HttpCode(200)
  @TenantResource("message")
  @RequirePermission("messaging.send")
  cancel(@Auth() auth: AuthContext, @Param("id", ParseUUIDPipe) id: string) {
    return this.canceller.execute(auth, id);
  }
}
