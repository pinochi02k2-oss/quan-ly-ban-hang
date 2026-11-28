import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { OutboxModule } from "../outbox/outbox.module";
import {
  DecidePolicy,
  ListPolicies,
  PolicyReader,
  PolicyRepository,
  ProposePolicy,
} from "./application/policies";
import { PgPolicyRepository } from "./infrastructure/pg-policy.repository";
import { PoliciesController } from "./interface/http/policies.controller";

/** Versioned, owner-approved automation policies. Depends on nothing domain-specific; others read it. */
@Module({
  imports: [AuditModule, OutboxModule],
  controllers: [PoliciesController],
  providers: [
    { provide: PolicyRepository, useClass: PgPolicyRepository },
    PolicyReader,
    ListPolicies,
    ProposePolicy,
    DecidePolicy,
  ],
  exports: [PolicyReader],
})
export class PoliciesModule {}
