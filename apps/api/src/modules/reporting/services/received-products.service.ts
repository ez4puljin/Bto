import { Inject, Injectable } from '@nestjs/common';
import { PRICE_REVIEW_REASONS } from '@tugeel/shared/pricing';
import { type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import {
  type AuthContext,
  AuditQueryService,
  AuditService,
  StorageService,
  UserNamesService,
} from '../../identity';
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
  /** Warehouses or halls; absent or empty: every location. */
  warehouseIds?: number[];
  /** Only these receipts (the ticked ones); absent or empty: every receipt of the period. */
  receiptIds?: number[];
}

/**
 * Where the prices of a receipt stand (ADR-0384): UNCHECKED — the accountant has not checked them
 * yet; REVIEWING — checked, but some still wait in «Үнэ хянах»; REVIEWED — nothing is left.
 */
export const RECEIVED_PRICE_STATUSES = ['UNCHECKED', 'REVIEWING', 'REVIEWED'] as const;
export type ReceivedPriceStatus = (typeof RECEIVED_PRICE_STATUSES)[number];

/** The page's price filter: reviewed altogether, or anything still open. */
export const RECEIVED_PRICE_FILTERS = ['reviewed', 'open'] as const;
export type ReceivedPriceFilter = (typeof RECEIVED_PRICE_FILTERS)[number];

export interface ReceivedName {
  id: number;
  name: string;
}

/** One posted receipt of the period, as far as the chosen locations are concerned. */
export interface ReceivedReceipt {
  id: number;
  number: string | null;
  date: string;
  supplierName: string | null;
  /** The chosen locations it brought goods to. */
  warehouses: ReceivedName[];
  /**
   * Who confirmed the goods at those locations, or the sellers who scanned them in at the
   * supermarket; who posted the receipt when neither is known.
   */
  receivers: ReceivedName[];
  /** Different products it brought there. */
  products: number;
  priceStatus: ReceivedPriceStatus;
  /** Its prices that wait in «Үнэ хянах». */
  waitingPrices: number;
}

export interface ReceivedReceiptsReport {
  from: string;
  to: string;
  /** Newest first. */
  receipts: ReceivedReceipt[];
  /** More receipts came than one list holds (`MAX_RECEIPTS`). */
  truncated: boolean;
}

/** What a PDF was made of: the page's filters and the ticked receipts. */
export interface ReceivedPdfInput extends ReceivedProductsFilter {
  receiptIds: number[];
  receiverId?: number;
  price?: ReceivedPriceFilter;
}

/** One downloaded PDF: who, when, with which conditions (names as they were then). */
export interface ReceivedPdf {
  id: number;
  downloadedAt: Date;
  userId: number | null;
  userName: string;
  from: string;
  to: string;
  /** Empty: every location. */
  warehouses: ReceivedName[];
  receiver: ReceivedName | null;
  price: ReceivedPriceFilter | null;
  receipts: { id: number; number: string | null }[];
  products: number;
}

type PdfSnapshot = Omit<ReceivedPdf, 'id' | 'downloadedAt' | 'userId' | 'userName'>;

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
/** One list of receipts, and the most one PDF is made of (their ids travel in the address). */
export const MAX_RECEIPTS = 1000;

/** The downloads live in the append-only audit log, as the Милко report's do. */
const PDF_ENTITY = 'report_pdf';
const PDF_ENTITY_ID = 'received-products';

const idList = (ids: readonly number[]): SQL =>
  sql.join(
    ids.map((id) => sql`${id}::bigint`),
    sql`, `,
  );

/** The day a line's goods came: its receipt's, or the day awaited goods were confirmed (ADR-0421). */
const CAME_ON = sql`coalesce((l.arrived_at AT TIME ZONE 'Asia/Ulaanbaatar')::date, r.effective_date)`;

/**
 * The lines of the posted receipts that brought goods to the chosen locations in the period; goods
 * still awaited have not come.
 */
function receivedLines(filter: ReceivedProductsFilter): SQL {
  const at = filter.warehouseIds?.length
    ? sql`AND l.warehouse_id IN (${idList(filter.warehouseIds)})`
    : sql``;
  const of = filter.receiptIds?.length ? sql`AND r.id IN (${idList(filter.receiptIds)})` : sql``;
  return sql`FROM public.goods_receipt_lines l
             JOIN public.goods_receipts r ON r.id = l.receipt_id
            WHERE r.status = 'POSTED' AND l.superseded_at IS NULL AND l.qty_base > 0
              AND l.arrival_warehouse_id IS NULL
              AND ${CAME_ON} BETWEEN ${filter.from}::date AND ${filter.to}::date
              ${at} ${of}`;
}

/** A `[{id, name}]` column built with `jsonb_agg` (a bigint id is a JSON number there). */
const namesOf = (value: unknown): ReceivedName[] => (value ?? []) as ReceivedName[];

@Injectable()
export class ReceivedProductsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly history: AuditQueryService,
    private readonly names: UserNamesService,
  ) {}

  /**
   * The period's receipts to tick for the PDF (owner 2026-12-23 «Орлогын баримтаар харагддаг байх»):
   * where each brought goods, who received them and where its prices stand. No amounts.
   */
  async receipts(filter: ReceivedProductsFilter): Promise<ReceivedReceiptsReport> {
    const range = checkedRange(filter.from, filter.to);
    const rows = await rowsOf(
      this.db,
      sql`WITH lines AS (
            SELECT l.receipt_id, l.warehouse_id, l.product_id ${receivedLines({ ...filter, ...range })}),
          counts AS (
            SELECT receipt_id, count(DISTINCT product_id) AS products FROM lines GROUP BY receipt_id),
          places AS (SELECT DISTINCT receipt_id, warehouse_id FROM lines),
          spots AS (
            SELECT pl.receipt_id,
                   jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name) ORDER BY w.name) AS list
              FROM places pl JOIN public.warehouses w ON w.id = pl.warehouse_id
             GROUP BY pl.receipt_id),
          confirmers AS (
            SELECT DISTINCT pl.receipt_id, c.confirmed_by AS user_id
              FROM places pl
              JOIN public.goods_receipt_confirmations c
                ON c.receipt_id = pl.receipt_id AND c.warehouse_id = pl.warehouse_id
             WHERE c.confirmed_by IS NOT NULL
            UNION
            -- The supermarket's: the sellers who scanned the goods in, not the one who matched them.
            SELECT sr.receipt_id, srl.entered_by
              FROM counts
              JOIN public.store_receivings sr ON sr.receipt_id = counts.receipt_id
              JOIN public.store_receiving_lines srl ON srl.receiving_id = sr.id
             WHERE srl.entered_by IS NOT NULL),
          receivers AS (
            SELECT cf.receipt_id,
                   jsonb_agg(jsonb_build_object('id', u.id, 'name', u.full_name)
                             ORDER BY u.full_name) AS list
              FROM confirmers cf JOIN public.users u ON u.id = cf.user_id
             GROUP BY cf.receipt_id),
          waiting AS (
            SELECT e.receipt_id, count(*) AS prices
              FROM public.base_price_states s
              JOIN public.base_price_events e ON e.id = s.last_event_id
              LEFT JOIN public.price_reviews pr ON pr.event_id = e.id
             WHERE e.kind = 'SKIPPED' AND pr.event_id IS NULL
               AND e.reason IN (${sql.join(
                 PRICE_REVIEW_REASONS.map((reason) => sql`${reason}`),
                 sql`, `,
               )})
             GROUP BY e.receipt_id)
          SELECT r.id, r.number, r.effective_date, r.costing_status, s.name AS supplier_name,
                 counts.products, spots.list AS warehouses,
                 coalesce(receivers.list,
                          CASE WHEN poster.id IS NULL THEN NULL
                               ELSE jsonb_build_array(
                                 jsonb_build_object('id', poster.id, 'name', poster.full_name)) END
                         ) AS receivers,
                 coalesce(waiting.prices, 0) AS waiting
            FROM counts
            JOIN public.goods_receipts r ON r.id = counts.receipt_id
            JOIN spots ON spots.receipt_id = r.id
            LEFT JOIN receivers ON receivers.receipt_id = r.id
            LEFT JOIN waiting ON waiting.receipt_id = r.id
            LEFT JOIN public.users poster ON poster.id = r.posted_by
            LEFT JOIN public.suppliers s ON s.id = r.supplier_id
           ORDER BY r.effective_date DESC, r.id DESC
           LIMIT ${MAX_RECEIPTS + 1}`,
    );
    return {
      ...range,
      receipts: rows.slice(0, MAX_RECEIPTS).map((row): ReceivedReceipt => {
        const unchecked = textOrNull(row.costing_status) === 'PENDING';
        const waiting = unchecked ? 0 : int(row.waiting);
        return {
          id: int(row.id),
          number: textOrNull(row.number),
          date: dateText(row.effective_date) ?? range.to,
          supplierName: textOrNull(row.supplier_name),
          warehouses: namesOf(row.warehouses),
          receivers: namesOf(row.receivers),
          products: int(row.products),
          priceStatus: unchecked ? 'UNCHECKED' : waiting > 0 ? 'REVIEWING' : 'REVIEWED',
          waitingPrices: waiting,
        };
      }),
      truncated: rows.length > MAX_RECEIPTS,
    };
  }

  /** Records one downloaded PDF (owner 2026-12-23 «Ямар нөхцөлтэйгээр хэн pdf үүсгэж авсан»). */
  async recordPdf(actor: AuthContext, input: ReceivedPdfInput): Promise<void> {
    const range = checkedRange(input.from, input.to);
    const [warehouses, receivers, receipts, counted] = await Promise.all([
      input.warehouseIds?.length
        ? rowsOf(
            this.db,
            sql`SELECT id, name FROM public.warehouses
                 WHERE id IN (${idList(input.warehouseIds)}) ORDER BY name`,
          )
        : [],
      input.receiverId ? this.names.namesOf([input.receiverId]) : new Map<number, string>(),
      rowsOf(
        this.db,
        sql`SELECT id, number FROM public.goods_receipts
             WHERE id IN (${idList(input.receiptIds)}) ORDER BY id`,
      ),
      rowsOf(
        this.db,
        sql`SELECT count(DISTINCT p.id) AS products FROM public.products p
             WHERE p.status = 'ACTIVE'
               AND p.id IN (SELECT l.product_id ${receivedLines({ ...input, ...range })})`,
      ),
    ]);
    const after: PdfSnapshot = {
      ...range,
      warehouses: warehouses.map((row) => ({ id: int(row.id), name: scalar(row.name) })),
      receiver: input.receiverId
        ? { id: input.receiverId, name: receivers.get(input.receiverId) ?? '' }
        : null,
      price: input.price ?? null,
      receipts: receipts.map((row) => ({ id: int(row.id), number: textOrNull(row.number) })),
      products: int(counted[0]?.products ?? 0),
    };
    await inTransaction(this.db, (tx) =>
      this.audit.record(tx, actor, {
        action: 'PDF_DOWNLOADED',
        entity: PDF_ENTITY,
        entityId: PDF_ENTITY_ID,
        after,
      }),
    );
  }

  /** The downloaded PDFs, newest first. */
  async pdfs(
    cursor?: string,
    limit?: number,
  ): Promise<{ data: ReceivedPdf[]; nextCursor: string | null }> {
    const page = await this.history.entriesOf({
      targets: [{ entity: PDF_ENTITY, ids: [PDF_ENTITY_ID] }],
      ...(cursor ? { cursor } : {}),
      ...(limit ? { limit } : {}),
    });
    const names = await this.names.namesOf(
      page.data.flatMap((row) => (row.actorId === null ? [] : [row.actorId])),
    );
    return {
      data: page.data.map((row) => ({
        ...(row.after as PdfSnapshot),
        id: row.id,
        downloadedAt: row.occurredAt,
        userId: row.actorId,
        userName: (row.actorId === null ? null : names.get(row.actorId)) ?? row.actorUsername ?? '',
      })),
      nextCursor: page.nextCursor,
    };
  }

  async report(filter: ReceivedProductsFilter): Promise<ReceivedProductsReport> {
    const range = checkedRange(filter.from, filter.to);
    const rows = await rowsOf(
      this.db,
      sql`WITH today AS (SELECT (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date AS d),
          received AS (
            SELECT l.product_id, max(${CAME_ON}) AS received_on
              ${receivedLines({ ...filter, ...range })}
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
