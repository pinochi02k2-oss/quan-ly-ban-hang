import { Module } from '@nestjs/common';
import { ExcelWriter } from './application/excel-writer';
import { WriteExcelFileWriter } from './infrastructure/write-excel-file.writer';

/** Export snapshots and files (Phase 7). 7.3: the ExcelWriter port and its adapter (ADR-012). */
@Module({
  providers: [{ provide: ExcelWriter, useClass: WriteExcelFileWriter }],
  exports: [ExcelWriter],
})
export class ExportsModule {}
