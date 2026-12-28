import { Decimal } from '@tugeel/shared/money';
import { SALES_PROGRESS_PERIODS, type SalesProgressPeriod } from '@tugeel/shared/pos';
import { idParam, reportHref } from './report-helpers';
import type {
  WarehouseProgress,
  WarehouseProgressCategory,
  WarehouseProgressFigure as Figure,
  WarehouseProgressWarehouse,
} from './warehouse-progress-api';

/** What the address narrows the figures to. */
export interface ProgressParams {
  period: SalesProgressPeriod;
  warehouse?: number | undefined;
  supplier?: number | undefined;
  rep?: number | undefined;
  customer?: number | undefined;
  category?: number | undefined;
}

export const PROGRESS_PATH = '/inventory/sales-progress';
/** A week has something to be compared with every day; it is the page's first view. */
export const DEFAULT_PERIOD: SalesProgressPeriod = 'WEEK';

export function progressParams(search: URLSearchParams): ProgressParams {
  return {
    period:
      SALES_PROGRESS_PERIODS.find((value) => value === search.get('period')) ?? DEFAULT_PERIOD,
    warehouse: idParam(search.get('w')),
    supplier: idParam(search.get('s')),
    rep: idParam(search.get('rep')),
    customer: idParam(search.get('c')),
    category: idParam(search.get('cat')),
  };
}

/** The report behind a row, keeping what is already chosen. */
export function progressReportHref(params: ProgressParams): string {
  return reportHref(`${PROGRESS_PATH}/report`, {
    period: params.period === DEFAULT_PERIOD ? null : params.period,
    w: params.warehouse,
    s: params.supplier,
    rep: params.rep,
    c: params.customer,
    cat: params.category,
  });
}

/** Up or down against the same days before; null when Bto has nothing to compare with. */
export function changeOf(row: Figure): Decimal | null {
  if (row.previous === null || row.comparable === null) return null;
  return new Decimal(row.comparable).minus(row.previous);
}

const sizeOf = (row: Figure) => changeOf(row) ?? new Decimal(0);

/** Whatever grew, the largest rise first. */
export const grown = <T extends Figure>(rows: readonly T[]): T[] =>
  rows.filter((row) => sizeOf(row).gt(0)).sort((a, b) => sizeOf(b).cmp(sizeOf(a)));

/** Whatever fell, the largest fall first. */
export const fallen = <T extends Figure>(rows: readonly T[]): T[] =>
  rows.filter((row) => sizeOf(row).lt(0)).sort((a, b) => sizeOf(a).cmp(sizeOf(b)));

/** Whatever sold, the most first. */
export const largest = <T extends Figure>(rows: readonly T[]): T[] =>
  rows
    .filter((row) => !new Decimal(row.sales).isZero())
    .sort((a, b) => new Decimal(b.sales).cmp(a.sales));

const plus = (a: string | null, b: string | null): string | null =>
  a === null || b === null ? null : new Decimal(a).plus(b).toFixed(2);

export interface CategoryGroup extends Figure {
  id: number | null;
  name: string | null;
  /** The categories below it that sold; empty for one that holds its products itself. */
  children: WarehouseProgressCategory[];
}

/** The categories under their top-level group, each group the sum of what is in it. */
export function categoryGroups(rows: readonly WarehouseProgressCategory[]): CategoryGroup[] {
  const groups = new Map<number | null, CategoryGroup>();
  for (const row of rows) {
    const id = row.parentId ?? row.id;
    const known = groups.get(id);
    const children = row.parentId === null ? [] : [row];
    if (known) {
      known.sales = plus(known.sales, row.sales) ?? known.sales;
      known.comparable = plus(known.comparable, row.comparable);
      known.previous = plus(known.previous, row.previous);
      known.children.push(...children);
    } else {
      groups.set(id, {
        id,
        name: row.parentId === null ? row.name : row.parentName,
        sales: row.sales,
        comparable: row.comparable,
        previous: row.previous,
        children,
      });
    }
  }
  return [...groups.values()]
    .map((group) => ({ ...group, children: bySize(group.children) }))
    .sort((a, b) => new Decimal(b.sales).cmp(a.sales));
}

/** The most sold first; what sold only before stays, at the end. */
export const bySize = <T extends Figure>(rows: readonly T[]): T[] =>
  [...rows].sort(
    (a, b) =>
      new Decimal(b.sales).cmp(a.sales) || new Decimal(b.previous ?? 0).cmp(a.previous ?? 0),
  );

const SERIES = 5;

/** A warehouse keeps its colour whatever sold most: by its place in the list of ids. */
export function warehouseSlots(
  warehouses: readonly Pick<WarehouseProgressWarehouse, 'id'>[],
): Map<number, number> {
  const ids = warehouses.map((row) => row.id).sort((a, b) => a - b);
  return new Map(ids.map((id, index) => [id, index]));
}
/** The design has five series colours; whatever is past them is grey, never a second red. */
export const slotColor = (slot = 0): string =>
  slot < SERIES ? `var(--series-${slot + 1})` : 'var(--muted-foreground)';

/** «Борлуулалт /Бараагаар/» with the same conditions: down to each document (net of VAT there). */
export function documentsHref(
  view: WarehouseProgress,
  params: ProgressParams,
  product?: { id: number; sku: string; name: string },
): string {
  return reportHref('/reports/product-sales', {
    from: view.from,
    to: view.to,
    src: 'WHOLESALE',
    w: params.warehouse,
    br: params.supplier,
    rep: params.rep,
    c: params.customer,
    cat: params.category,
    pr: product?.id,
    prn: product ? `${product.sku} - ${product.name}` : null,
  });
}
