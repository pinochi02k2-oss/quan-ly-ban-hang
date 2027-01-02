import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection } from '../../../../shared/interface/decorators';
import { ApiProblems } from '../../../../shared/interface/openapi';
import { ReadImportWarning } from '../../application/import-warning';

@ApiTags('central-operations')
@ApiProblems(401, 403)
@Controller('import-warning')
export class ImportWarningController {
  constructor(private readonly read: ReadImportWarning) {}

  /**
   * The open warning that rows of a File B wait because the import of the result file is blocked (ADR-016 MT-1, OD-8): `{ warning }`, or null
   * in it. For the roles `shop_owner` and `shop_manager`; 403 for everybody else, OPERATOR_NOT_ALLOWED for an operator. `blockedUntil` is
   * null when nothing blocks the import any more.
   */
  @Get()
  @TenantCollection()
  @RequirePermission('shipments.read')
  async index(@Auth() auth: AuthContext) {
    return { warning: await this.read.execute(auth) };
  }
}
