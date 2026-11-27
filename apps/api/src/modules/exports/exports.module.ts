import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { OrdersModule } from '../orders/orders.module';
import { OutboxModule } from '../outbox/outbox.module';
import { ExcelWriter } from './application/excel-writer';
import { DownloadExportFile, GenerateExportFiles, ListExportFiles } from './application/files';
import { ExportRepository, FileStore } from './application/ports';
import { SnapshotBuilder } from './application/snapshot-builder';
import { CreateBatchForRun, MarkStaleVersions, ReadExports, RegenerateVersion, VersionService } from './application/versions';
import { PgExportRepository } from './infrastructure/pg-export.repository';
import { PgFileStore } from './infrastructure/pg-file-store';
import { WriteExcelFileWriter } from './infrastructure/write-excel-file.writer';
import { ExportsController } from './interface/http/exports.controller';

/** Export batches, immutable versions and their staleness (7.4); the Excel writer (7.3); File A/B, storage and downloads (7.5). */
@Module({
  imports: [AuditModule, OutboxModule, OrdersModule],
  controllers: [ExportsController],
  providers: [
    { provide: ExcelWriter, useClass: WriteExcelFileWriter },
    { provide: ExportRepository, useClass: PgExportRepository },
    { provide: FileStore, useClass: PgFileStore },
    SnapshotBuilder,
    VersionService,
    CreateBatchForRun,
    MarkStaleVersions,
    RegenerateVersion,
    ReadExports,
    GenerateExportFiles,
    ListExportFiles,
    DownloadExportFile,
  ],
  exports: [ExcelWriter, CreateBatchForRun, MarkStaleVersions, GenerateExportFiles],
})
export class ExportsModule {}
