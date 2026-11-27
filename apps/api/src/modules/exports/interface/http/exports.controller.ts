import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantResource } from '../../../../shared/interface/decorators';
import { ApiProblems } from '../../../../shared/interface/openapi';
import { ReadExports, RegenerateVersion } from '../../application/versions';

@ApiTags('exports')
@ApiProblems(400, 401, 403, 404)
@Controller()
export class ExportsController {
  constructor(
    private readonly read: ReadExports,
    private readonly regenerate: RegenerateVersion,
  ) {}

  @Get('livestreams/:id/export-batches')
  @TenantResource('livestream')
  @RequirePermission('batches.read')
  async batches(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return { items: await this.read.batches(auth, id) };
  }

  @Get('export-batches/:id')
  @TenantResource('export_batch')
  @RequirePermission('batches.read')
  batch(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.read.batch(auth, id);
  }

  /** Generates the next version from live data and supersedes the current one. */
  @Post('export-batches/:id/regenerate')
  @HttpCode(200)
  @TenantResource('export_batch')
  @RequirePermission('batches.generate')
  regen(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.regenerate.execute(auth, id);
  }

  /** The frozen snapshot: items (with decrypted rows), money and exception codes, plus status history. */
  @Get('export-versions/:id')
  @TenantResource('export_version')
  @RequirePermission('batches.read')
  version(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.read.version(auth, id);
  }

  /** Whether the stored content hash still matches a fresh recomputation from live data (V-5). */
  @Get('export-versions/:id/freshness')
  @TenantResource('export_version')
  @RequirePermission('batches.read')
  freshness(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.read.freshness(auth, id);
  }
}
