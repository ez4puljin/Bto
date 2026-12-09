import { Inject, Injectable } from '@nestjs/common';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError } from '../../../common/errors/app-error';
import { CatalogService } from '../../catalog';
import { AuditService, type AuthContext } from '../../identity';
import { reprintOf } from './reprint';
import { type OrderDetail, SalesOrderQueryService } from './sales-order-query.service';

/**
 * An order's sales document printed again (ADR-0313, owner 2026-12-09: an order that never passed
 * a printing stage): the holder of `sales.orders.reprint` gets any order, on a board or off it,
 * whole (every warehouse's lines), at the quantities prepared for it now and the order's frozen
 * prices. It only reads the order and writes an audit row: no sale, no stock or ledger entry, no
 * VAT receipt. An order nothing was prepared for is refused.
 */
@Injectable()
export class SalesReprintService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly queries: SalesOrderQueryService,
    private readonly catalog: CatalogService,
    private readonly audit: AuditService,
  ) {}

  async reprint(ctx: AuthContext, id: number): Promise<OrderDetail> {
    // The right is the authorisation: the order is read as a plain staff actor, so neither the
    // stages' VIEW rights nor a keeper's warehouses narrow it.
    const order = await this.queries.detail({ kind: 'STAFF', userId: ctx.userId }, id);
    const products = await this.catalog.getMany([
      ...new Set(order.lines.map((line) => line.productId)),
    ]);
    const document = reprintOf(order, new Map(products.map((p) => [p.id, p.baseUnit.id])));
    if (document.lines.length === 0) {
      throw new AppError('REPRINT_NOTHING_PREPARED', 'the order has no prepared quantity', {
        number: order.number ?? String(order.id),
      });
    }
    await inTransaction(this.db, async (tx) => {
      await this.audit.record(tx, ctx, {
        action: 'REPRINT',
        entity: 'sales_orders',
        entityId: id,
        after: {
          number: order.number,
          status: order.status,
          lines: document.lines.length,
          total: document.total?.toFixed(0) ?? null,
        },
      });
    });
    return document;
  }
}
