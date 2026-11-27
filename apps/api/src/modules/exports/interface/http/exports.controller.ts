import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Res, StreamableFile } from '@nestjs/common';
import { ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantResource } from '../../../../shared/interface/decorators';
import { ApiProblems } from '../../../../shared/interface/openapi';
import { DownloadExportFile, GenerateExportFiles, ListExportFiles } from '../../application/files';
import { ReadExports, RegenerateVersion } from '../../application/versions';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

@ApiTags('exports')
@ApiProblems(400, 401, 403, 404)
@Controller()
export class ExportsController {
  constructor(
    private readonly read: ReadExports,
    private readonly regenerate: RegenerateVersion,
    private readonly generateFiles: GenerateExportFiles,
    private readonly listFiles: ListExportFiles,
    private readonly download: DownloadExportFile,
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

  /** File A (shop summary) and File B (one per carrier template) of a version, with their checksums. */
  @Get('export-versions/:id/files')
  @TenantResource('export_version')
  @RequirePermission('batches.read')
  async files(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return { items: await this.listFiles.execute(auth, id) };
  }

  /** Generates the files of a live version if the consumer has not (idempotent; returns the existing files otherwise). */
  @Post('export-versions/:id/files')
  @HttpCode(200)
  @TenantResource('export_version')
  @RequirePermission('batches.generate')
  generate(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.generateFiles.execute({ tenantId: auth.tenantId, userId: auth.userId }, id);
  }

  /** The exact stored bytes; the checksum is re-verified and the download audited. */
  @Get('export-files/:id/download')
  @ApiProduces(XLSX)
  @TenantResource('export_file')
  @RequirePermission('batches.read')
  async downloadFile(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const d = await this.download.execute(auth, id);
    res.setHeader('X-Content-SHA256', d.sha256);
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(d.bytes, { type: XLSX, disposition: `attachment; filename="${d.filename}"`, length: d.bytes.length });
  }
}
