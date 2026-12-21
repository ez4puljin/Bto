import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { StorageService } from '../../identity';
import { checkedRange } from './report-periods';
import { dateText, int, intOrNull, rowsOf, scalar, textOrNull } from './report-sql';

/**
 * «Агуулахад буусан бараа» (owner 2026-12-21: «сүүлд авсан орлогоны жагсаалтыг зурагтай үнэ
 * кодтой хамт pdf файл гаргадаг болго»): the products that came in on a posted goods receipt in a
 * period, by category, with their picture, code and today's warehouse price, for the list sent to
 * the customers as a PDF. No costs: a receipt's price never leaves the server here.
 */
export interface ReceivedProductsFilter {
  from: string;
  to: string;
  /** One warehouse or hall; absent: every wholesale warehouse. */
  warehouseId?: number;
}

export interface ReceivedProduct {
  productId: number;
  sku: string;
  name: string;
  categoryId: number | null;
  /** The base unit's name; the price is for one of it. */
  unit: string | null;
  /** Today's warehouse price of one base unit (whole MNT, VAT included); null when none is set. */
  price: string | null;
  /** The primary picture's thumbnail (a same-origin path), or null. */
  thumbUrl: string | null;
  /** The last receipt's business date in the period. */
  receivedOn: string;
}

export interface ReceivedProductsCategory {
  /** Null: products without a category, last. */
  id: number | null;
  name: string | null;
  count: number;
}

export interface ReceivedProductsReport {
  from: string;
  to: string;
  /** In the categories' code order («101…» before «102…»), as the products are. */
  categories: ReceivedProductsCategory[];
  products: ReceivedProduct[];
  /** More products came in than one list holds (`MAX_PRODUCTS`). */
  truncated: boolean;
}

/** A PDF of this many products is about 200 phone pages; a longer one is not read by anyone. */
const MAX_PRODUCTS = 3000;

@Injectable()
export class ReceivedProductsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly storage: StorageService,
  ) {}

  async report(filter: ReceivedProductsFilter): Promise<ReceivedProductsReport> {
    const range = checkedRange(filter.from, filter.to);
    const warehouse = filter.warehouseId ?? null;
    const rows = await rowsOf(
      this.db,
      sql`WITH today AS (SELECT (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date AS d),
          received AS (
            SELECT l.product_id, max(r.effective_date) AS received_on
              FROM public.goods_receipt_lines l
              JOIN public.goods_receipts r ON r.id = l.receipt_id
              JOIN public.warehouses w ON w.id = l.warehouse_id
             WHERE r.status = 'POSTED'
               AND r.effective_date BETWEEN ${range.from}::date AND ${range.to}::date
               AND (CASE WHEN ${warehouse}::bigint IS NULL THEN w.kind = 'WHOLESALE'
                         ELSE l.warehouse_id = ${warehouse}::bigint END)
             GROUP BY l.product_id)
          SELECT p.id AS product_id, p.sku, p.name, p.category_id, c.name AS category_name,
                 rc.received_on,
                 (SELECT u.name FROM public.product_units pu JOIN public.uoms u ON u.id = pu.uom_id
                   WHERE pu.product_id = p.id AND pu.is_base ORDER BY pu.id LIMIT 1) AS unit,
                 (SELECT t.warehouse_price FROM public.product_prices t, today
                   WHERE t.product_id = p.id AND t.valid_from <= today.d
                     AND (t.valid_to IS NULL OR t.valid_to > today.d)
                   ORDER BY t.valid_from DESC, t.id DESC LIMIT 1) AS price,
                 (SELECT i.thumb_file_id FROM public.product_images i
                   WHERE i.product_id = p.id AND i.is_primary LIMIT 1) AS thumb_file_id
            FROM received rc
            JOIN public.products p ON p.id = rc.product_id AND p.status = 'ACTIVE'
            LEFT JOIN public.categories c ON c.id = p.category_id
           ORDER BY c.id IS NULL,
                    lpad(coalesce(c.sku_from::text, '99999999999999999999'), 20, '0'),
                    c.id, p.name, p.sku
           LIMIT ${MAX_PRODUCTS + 1}`,
    );
    const truncated = rows.length > MAX_PRODUCTS;
    const shown = rows.slice(0, MAX_PRODUCTS);
    const thumbIds = shown
      .map((row) => intOrNull(row.thumb_file_id))
      .filter((id): id is number => id !== null);
    const urls = await this.storage.publicUrls(thumbIds);
    const categories: ReceivedProductsCategory[] = [];
    const products = shown.map((row): ReceivedProduct => {
      const categoryId = intOrNull(row.category_id);
      const last = categories[categories.length - 1];
      if (last && last.id === categoryId) last.count += 1;
      else categories.push({ id: categoryId, name: textOrNull(row.category_name), count: 1 });
      const thumb = intOrNull(row.thumb_file_id);
      return {
        productId: int(row.product_id),
        sku: scalar(row.sku),
        name: scalar(row.name),
        categoryId,
        unit: textOrNull(row.unit),
        price: textOrNull(row.price),
        thumbUrl: thumb === null ? null : (urls.get(thumb) ?? null),
        receivedOn: dateText(row.received_on) ?? range.to,
      };
    });
    return { from: range.from, to: range.to, categories, products, truncated };
  }
}
