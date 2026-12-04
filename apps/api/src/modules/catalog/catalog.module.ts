import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { CatalogRepository } from './application/ports';
import { AddVariant, CreateProduct, GetProduct, ListProducts, UpdateProduct, UpdateVariant } from './application/use-cases';
import { PgCatalogRepository } from './infrastructure/pg-catalog.repository';
import { CatalogController } from './interface/http/catalog.controller';

@Module({
  imports: [AuditModule],
  controllers: [CatalogController],
  providers: [{ provide: CatalogRepository, useClass: PgCatalogRepository }, CreateProduct, ListProducts, GetProduct, UpdateProduct, AddVariant, UpdateVariant],
  exports: [CatalogRepository],
})
export class CatalogModule {}
