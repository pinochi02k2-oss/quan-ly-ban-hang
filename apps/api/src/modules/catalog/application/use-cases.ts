import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { AppError, notFound } from '../../../shared/application/errors';
import { TransactionRunner } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { CatalogRepository, type CatalogStatus, type NewVariant, type ProductView, type VariantView } from './ports';

const versionConflict = () => new AppError('PRECONDITION_FAILED', 'VERSION_CONFLICT', 'The resource was changed by someone else');

@Injectable()
export class CreateProduct {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly catalog: CatalogRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, p: { name: string; description: string | null; variants: NewVariant[] }): Promise<ProductView> {
    return this.tx.inTenant(auth, async (t) => {
      const id = await this.catalog.createProduct(t, { tenantId: auth.tenantId, name: p.name, description: p.description, createdBy: auth.userId });
      for (const v of p.variants) await this.catalog.addVariant(t, { ...v, tenantId: auth.tenantId, productId: id });
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'catalog.product_created',
        entityType: 'product',
        entityId: id,
        data: { variants: p.variants.map((v) => ({ sku: v.sku, price: v.price.toString(), sellableQty: v.sellableQty })) },
      });
      const created = await this.catalog.getProduct(t, id);
      if (!created) throw notFound();
      return created;
    });
  }
}

@Injectable()
export class ListProducts {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly catalog: CatalogRepository,
  ) {}

  execute(auth: AuthContext, p: { status?: CatalogStatus; limit: number }): Promise<ProductView[]> {
    return this.tx.inTenant(auth, (t) => this.catalog.listProducts(t, p));
  }
}

@Injectable()
export class GetProduct {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly catalog: CatalogRepository,
  ) {}

  async execute(auth: AuthContext, id: string): Promise<ProductView> {
    const p = await this.tx.inTenant(auth, (t) => this.catalog.getProduct(t, id));
    if (!p) throw notFound();
    return p;
  }
}

@Injectable()
export class UpdateProduct {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly catalog: CatalogRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, id: string, expectedVersion: number, patch: { name?: string; description?: string | null; status?: CatalogStatus }): Promise<ProductView> {
    return this.tx.inTenant(auth, async (t) => {
      const before = await this.catalog.getProduct(t, id);
      if (!before) throw notFound();
      if (!(await this.catalog.updateProduct(t, id, expectedVersion, patch))) throw versionConflict();
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'catalog.product_updated', entityType: 'product', entityId: id, data: { fields: Object.keys(patch) } });
      const after = await this.catalog.getProduct(t, id);
      if (!after) throw notFound();
      return after;
    });
  }
}

@Injectable()
export class AddVariant {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly catalog: CatalogRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, productId: string, v: NewVariant): Promise<VariantView> {
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.catalog.getProduct(t, productId))) throw notFound();
      const id = await this.catalog.addVariant(t, { ...v, tenantId: auth.tenantId, productId });
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'catalog.variant_created',
        entityType: 'product_variant',
        entityId: id,
        data: { productId, sku: v.sku, price: v.price.toString(), sellableQty: v.sellableQty },
      });
      const created = await this.catalog.getVariant(t, id);
      if (!created) throw notFound();
      return created;
    });
  }
}

@Injectable()
export class UpdateVariant {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly catalog: CatalogRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(
    auth: AuthContext,
    id: string,
    expectedVersion: number,
    patch: Parameters<CatalogRepository['updateVariant']>[3],
  ): Promise<VariantView> {
    return this.tx.inTenant(auth, async (t) => {
      const before = await this.catalog.getVariant(t, id);
      if (!before) throw notFound();
      if (!(await this.catalog.updateVariant(t, id, expectedVersion, patch))) throw versionConflict();
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'catalog.variant_updated',
        entityType: 'product_variant',
        entityId: id,
        data: {
          ...(patch.price ? { price: { before: before.price.toString(), after: patch.price.toString() } } : {}),
          ...(patch.sellableQty !== undefined ? { sellableQty: { before: before.sellableQty, after: patch.sellableQty } } : {}),
          fields: Object.keys(patch),
        },
      });
      const after = await this.catalog.getVariant(t, id);
      if (!after) throw notFound();
      return after;
    });
  }
}
