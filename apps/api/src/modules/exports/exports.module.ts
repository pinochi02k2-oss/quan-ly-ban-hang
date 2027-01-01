import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { LiveModule } from '../live/live.module';
import { OrdersModule } from '../orders/orders.module';
import { OutboxModule } from '../outbox/outbox.module';
import { PoliciesModule } from '../policies/policies.module';
import { ExcelWriter } from './application/excel-writer';
import { ApprovalLifecycle } from './application/approval-lifecycle';
import { ApprovalRepository } from './application/approval-ports';
import { DecideApproval, OpenApprovalRequest, ReadApproval } from './application/approvals';
import { R13Switch } from './application/r13-switch';
import { SubmissionGate } from './application/submission-gate';
import { DownloadExportFile, GenerateExportFiles, ListExportFiles } from './application/files';
import { ExportRepository, FileStore } from './application/ports';
import { SnapshotBuilder } from './application/snapshot-builder';
import { CreateBatchForRun, MarkStaleVersions, ReadExports, RegenerateVersion, VersionService } from './application/versions';
import { VersionOutlook } from './application/version-outlook';
import { ListWaitingOrders, MakeNextVersion } from './application/waiting-orders';
import { PgApprovalRepository } from './infrastructure/pg-approval.repository';
import { PgExportRepository } from './infrastructure/pg-export.repository';
import { PgFileStore } from './infrastructure/pg-file-store';
import { WriteExcelFileWriter } from './infrastructure/write-excel-file.writer';
import { ExportsController } from './interface/http/exports.controller';

/** Export batches, immutable versions and their staleness (7.4); the Excel writer (7.3); File A/B, storage and downloads (7.5); the approval gate (7.6). */
@Module({
  imports: [AuditModule, LiveModule, OutboxModule, OrdersModule, PoliciesModule],
  controllers: [ExportsController],
  providers: [
    { provide: ExcelWriter, useClass: WriteExcelFileWriter },
    { provide: ExportRepository, useClass: PgExportRepository },
    { provide: FileStore, useClass: PgFileStore },
    { provide: ApprovalRepository, useClass: PgApprovalRepository },
    ApprovalLifecycle,
    OpenApprovalRequest,
    DecideApproval,
    ReadApproval,
    R13Switch,
    SubmissionGate,
    SnapshotBuilder,
    VersionService,
    CreateBatchForRun,
    MarkStaleVersions,
    RegenerateVersion,
    ListWaitingOrders,
    MakeNextVersion,
    VersionOutlook,
    ReadExports,
    GenerateExportFiles,
    ListExportFiles,
    DownloadExportFile,
  ],
  exports: [ExcelWriter, CreateBatchForRun, MarkStaleVersions, GenerateExportFiles, OpenApprovalRequest, SubmissionGate, FileStore, R13Switch, VersionOutlook],
})
export class ExportsModule {}
