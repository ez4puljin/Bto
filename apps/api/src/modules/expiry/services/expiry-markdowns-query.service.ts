import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  formatExpiryBarcode,
  type ExpiryChannel,
  type ExpiryMarkdownListRow,
  type ExpiryMarkdownState,
} from '@tugeel/shared/expiry';
import { Decimal } from '@tugeel/shared/money';
import { sql, type SQL } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import {
  decodeCursor,
  DEFAULT_PAGE_LIMIT,
  invalidCursor,
  toPage,
} from '../../../common/pagination/page';
import { CatalogService, ProductQueryService } from '../../catalog';
import { type AuthContext, OrgService } from '../../identity';
import { EXPIRY_SALE_CONTEXTS, type ExpirySaleContexts } from '../ports';

export interface ExpiryMarkdownListQuery {
  state?: ExpiryMarkdownState;
  channel?: ExpiryChannel;
  q?: string;
  cursor?: string;
  limit?: number;
}

type Row = {
  id: number;
  item_id: number;
  revision: number;
  expiry_date: string;
  product_id: number;
  warehouse_id: number;
  channel: ExpiryChannel;
  context_id: number;
  price_mode: 'FIXED' | 'ORDINARY' | null;
  unit_price: string;
  buy_qty: string | null;
  free_qty: string | null;
  qty_budget: string;
  qty_sold: string;
  qty_available: string;
  state: ExpiryMarkdownState;
  starts_at: string;
  stopped_at: string | null;
  loss_amount: string;
  loss_basis: 'PRICE' | 'UNIT_PRICE' | null;
  loss_unit_price: string | null;
  discount_percent: number | null;
  charge_employees: boolean | null;
  liable_users: unknown;
};

/** A NUMERIC as the register's other reads print it: no trailing zeros ("10.000" → "10"). */
const plain = (value: string): string => new Decimal(value).toFixed();
const plainOrNull = (value: string | null): string | null => (value === null ? null : plain(value));

/** The approval's id is its own cursor: the list is newest first. 422 for anything else. */
function afterOf(cursor: string | undefined): number | null {
  const key = decodeCursor(cursor);
  if (key === undefined) return null;
  if (!Number.isSafeInteger(key.i) || (key.i as number) < 1) throw invalidCursor();
  return key.i as number;
}

/** The frozen people of an approval; anything but `{ id, fullName }` entries is left out. */
function peopleOf(value: unknown): { id: number; fullName: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return [];
    const { id, fullName } = entry as { id?: unknown; fullName?: unknown };
    return Number.isSafeInteger(id)
      ? [{ id: id as number, fullName: typeof fullName === 'string' ? fullName : String(id) }]
      : [];
  });
}

/**
 * «Хугацаанаас үүссэн» (ADR-0358 #1): every markdown approval of the register as one list beside the
 * discount programs, read only. What is left follows the same rule as a till's offer: the approval's
 * own budget less what it sold, never more than the record still holds. Products are named through
 * the catalogue's public service; nothing joins another module's tables.
 */
@Injectable()
export class ExpiryMarkdownsQueryService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly productQuery: ProductQueryService,
    private readonly org: OrgService,
    private readonly modules: ModuleRef,
  ) {}

  async list(
    ctx: AuthContext,
    query: ExpiryMarkdownListQuery,
  ): Promise<{ data: ExpiryMarkdownListRow[]; nextCursor: string | null }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const after = afterOf(query.cursor);
    const products = await this.narrowedProducts(query.q);
    if (products?.length === 0) return { data: [], nextCursor: null };
    const where: SQL[] = [sql`true`];
    if (query.state) where.push(sql`state = ${query.state}`);
    if (query.channel) where.push(sql`channel = ${query.channel}`);
    if (products) where.push(sql`product_id = ANY(${sql.param(products)}::bigint[])`);
    if (after !== null) where.push(sql`id < ${after}`);
    const result = await this.db.execute<Row & Record<string, unknown>>(sql`
      WITH approvals AS (
        SELECT m.id, m.item_id, m.revision, m.expiry_date::text AS expiry_date, m.product_id,
          m.warehouse_id, m.channel, m.context_id, m.price_mode, m.unit_price, m.buy_qty, m.free_qty,
          m.qty_budget, coalesce(b.qty_sold, 0) AS qty_sold, m.starts_at, st.stopped_at,
          m.loss_basis, m.loss_unit_price, m.discount_percent, m.charge_employees, m.liable_users,
          (st.markdown_id IS NOT NULL OR i.status = 'ARCHIVED') AS stopped,
          greatest(0, least(
            least(coalesce(src.qty_base, i.qty_floor + i.qty_warehouse), i.qty_floor + i.qty_warehouse)
              - (SELECT coalesce(sum(b2.qty_sold), 0) FROM expiry_markdown_balances b2
                 JOIN expiry_markdowns m2 ON m2.id = b2.markdown_id WHERE m2.item_id = m.item_id),
            m.qty_budget - coalesce(b.qty_sold, 0)
          )) AS qty_available,
          (SELECT coalesce(sum(s.loss_amount), 0) FROM expiry_sale_allocations s
             WHERE s.markdown_id = m.id)
            - (SELECT coalesce(sum(r.loss_amount), 0) FROM expiry_return_allocations r
               JOIN expiry_sale_allocations s ON s.id = r.sale_allocation_id
               WHERE s.markdown_id = m.id) AS loss_amount
        FROM expiry_markdowns m
        JOIN expiry_items i ON i.id = m.item_id
        LEFT JOIN expiry_markdown_stops st ON st.markdown_id = m.id
        LEFT JOIN expiry_markdown_balances b ON b.markdown_id = m.id
        LEFT JOIN expiry_item_sources src ON src.item_id = m.item_id
      ), listed AS (
        SELECT *, CASE WHEN stopped THEN 'STOPPED' WHEN qty_available <= 0 THEN 'SOLD_OUT'
          ELSE 'ACTIVE' END AS state
        FROM approvals
      )
      SELECT id::float8 AS id, item_id::float8 AS item_id, revision, expiry_date,
        product_id::float8 AS product_id, warehouse_id::float8 AS warehouse_id, channel,
        context_id::float8 AS context_id, price_mode, unit_price::text AS unit_price,
        buy_qty::text AS buy_qty, free_qty::text AS free_qty, qty_budget::text AS qty_budget,
        qty_sold::text AS qty_sold, qty_available::text AS qty_available, state,
        to_char(starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS starts_at,
        to_char(stopped_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS stopped_at,
        loss_amount::text AS loss_amount, loss_basis, loss_unit_price::text AS loss_unit_price,
        discount_percent, charge_employees, liable_users
      FROM listed WHERE ${sql.join(where, sql` AND `)}
      ORDER BY id DESC LIMIT ${limit + 1}
    `);
    const page = toPage(result.rows, limit, (row) => ({ i: row.id }));
    const [named, warehouses, contexts] = await Promise.all([
      this.catalog.getMany([...new Set(page.data.map((row) => row.product_id))]),
      this.org.warehouseNames([...new Set(page.data.map((row) => row.warehouse_id))]),
      this.modules.get<ExpirySaleContexts>(EXPIRY_SALE_CONTEXTS, { strict: false }).list(this.db),
    ]);
    const productOf = new Map(named.map((product) => [product.id, product]));
    const costs = ctx.permissions.has('inventory.costs.manage');
    const liability = ctx.permissions.has('expiry.liability.manage');
    return {
      nextCursor: page.nextCursor,
      data: page.data.map((row) => {
        const product = productOf.get(row.product_id);
        const context = contexts.find(
          (c) =>
            c.warehouseId === row.warehouse_id &&
            c.channel === row.channel &&
            c.contextId === row.context_id,
        );
        return {
          id: row.id,
          itemId: row.item_id,
          revision: row.revision,
          barcode: formatExpiryBarcode(row.id),
          expiryDate: row.expiry_date,
          product: {
            id: row.product_id,
            sku: product?.sku ?? '',
            name: product?.name ?? String(row.product_id),
          },
          warehouseId: row.warehouse_id,
          warehouseName: warehouses.get(row.warehouse_id) ?? null,
          channel: row.channel,
          contextId: row.context_id,
          contextName: context?.name ?? null,
          priceMode: row.price_mode ?? 'FIXED',
          unitPrice: plain(row.unit_price),
          buyQty: plainOrNull(row.buy_qty),
          freeQty: plainOrNull(row.free_qty),
          qtyBudget: plain(row.qty_budget),
          qtySold: plain(row.qty_sold),
          qtyAvailable: plain(row.qty_available),
          state: row.state,
          startsAt: row.starts_at,
          stoppedAt: row.stopped_at,
          lossAmount: costs ? new Decimal(row.loss_amount).toFixed(2) : null,
          lossBasis: costs ? row.loss_basis : null,
          lossUnitPrice: costs ? plainOrNull(row.loss_unit_price) : null,
          discountPercent: row.discount_percent,
          chargeEmployees: liability ? row.charge_employees : null,
          liableUsers: liability ? peopleOf(row.liable_users) : [],
        };
      }),
    };
  }

  /** The products a text keeps of those with an approval; null: no text. */
  private async narrowedProducts(text: string | undefined): Promise<number[] | null> {
    const q = text?.trim();
    if (!q) return null;
    const rows = await this.db.execute<{ product_id: number } & Record<string, unknown>>(
      sql`SELECT DISTINCT product_id::float8 AS product_id FROM expiry_markdowns`,
    );
    const kept = rows.rows.map((row) => row.product_id);
    if (kept.length === 0) return kept;
    return (await this.productQuery.orderedIds({ q, onlyIds: kept }, kept.length)).ids;
  }
}
