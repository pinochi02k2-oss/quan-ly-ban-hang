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
import { AiReviewQueue } from "../../application/ai";

const listQuery = z.object({
  status: z.enum(["OPEN", "ACCEPTED", "REJECTED"]).optional(),
});
const decideBody = z
  .object({
    decision: z.enum(["ACCEPT", "REJECT"]),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

/** The AI review queue (ADR-009): proposals below the auto-accept threshold, and outputs that failed their schema. */
@ApiTags("ai")
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class AiReviewsController {
  constructor(private readonly queue: AiReviewQueue) {}

  @Get("ai-reviews")
  @TenantCollection()
  @RequirePermission("orders.read")
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    return {
      items: await this.queue.list(
        auth,
        parseInput(listQuery, query).status ?? null,
      ),
    };
  }

  /** A person decides; the module owning the subject applies an accepted proposal through its own use case. 409 INVALID_OUTPUT_CANNOT_BE_ACCEPTED. */
  @Post("ai-reviews/:id/decide")
  @HttpCode(200)
  @ApiZodBody(decideBody)
  @TenantResource("ai_review", { exampleBody: { decision: "REJECT" } })
  @RequirePermission("orders.manage")
  decide(
    @Auth() auth: AuthContext,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const b = parseInput(decideBody, body);
    return this.queue.decide(auth, id, {
      decision: b.decision,
      note: b.note ?? null,
    });
  }
}
