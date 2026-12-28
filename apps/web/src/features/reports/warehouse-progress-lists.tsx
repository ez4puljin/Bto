import { useTranslation } from 'react-i18next';
import { formatQty } from '@/lib/money';
import type { WarehouseProgress } from './warehouse-progress-api';
import {
  documentsHref,
  fallen,
  grown,
  largest,
  progressReportHref,
  type ProgressParams,
} from './warehouse-progress-logic';
import { RankCard, type RankRow } from './warehouse-progress-parts';

const L = 'reports.warehouseProgress' as const;

/**
 * The ranked lists of the page and of the report behind a row: products, suppliers, reps and
 * customers; what grew and fell only where there is a period to compare with. The report leaves out the list of what it is narrowed to.
 */
export function ProgressLists({
  view,
  params,
}: {
  view: WarehouseProgress;
  params: ProgressParams;
}) {
  const { t } = useTranslation();
  const compared = view.comparison !== null;
  const suppliers = view.suppliers.map((row): RankRow => ({
    ...row,
    key: String(row.id),
    name: row.name ?? t(`${L}.noSupplier`),
    to: row.id === null ? undefined : progressReportHref({ ...params, supplier: row.id }),
  }));
  const reps = view.reps.map((row): RankRow => ({
    ...row,
    key: row.app ? 'app' : String(row.userId),
    name: row.name ?? t(`${L}.${row.app ? 'app' : 'noAuthor'}`),
    note: [row.position, t(`${L}.ordersOf`, { count: row.orders })].filter(Boolean).join(' · '),
    to: row.userId === null ? undefined : progressReportHref({ ...params, rep: row.userId }),
  }));
  const customers = view.customers.map((row): RankRow => ({
    ...row,
    key: String(row.id),
    note: t(`${L}.ordersOf`, { count: row.orders }),
    to: progressReportHref({ ...params, customer: row.id }),
  }));
  const products = view.products.map((row): RankRow => ({
    ...row,
    key: String(row.id),
    note: `${row.sku} · ${formatQty(row.qty)} ${row.unit ?? ''}`.trim(),
    to: documentsHref(view, params, row),
  }));
  const narrowed = params.supplier ?? params.rep ?? params.customer ?? params.category;
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      {narrowed === undefined ? null : (
        <>
          <RankCard
            title={t(`${L}.productsTop`)}
            rows={largest(products)}
            by="amount"
            empty={t(`${L}.noSales`)}
          />
          {compared ? (
            <RankCard
              title={t(`${L}.productsDown`)}
              rows={fallen(products)}
              by="change"
              empty={t(`${L}.nothingDown`)}
            />
          ) : null}
        </>
      )}
      {params.supplier === undefined ? (
        <>
          {compared ? (
            <RankCard
              title={t(`${L}.suppliersUp`)}
              rows={grown(suppliers)}
              by="change"
              empty={t(`${L}.nothingUp`)}
            />
          ) : null}
          {compared ? (
            <RankCard
              title={t(`${L}.suppliersDown`)}
              rows={fallen(suppliers)}
              by="change"
              empty={t(`${L}.nothingDown`)}
            />
          ) : null}
          <RankCard
            title={t(`${L}.suppliersTop`)}
            rows={largest(suppliers)}
            by="amount"
            empty={t(`${L}.noSales`)}
          />
        </>
      ) : null}
      {params.rep === undefined ? (
        <RankCard
          title={t(`${L}.reps`)}
          rows={largest(reps)}
          by="amount"
          empty={t(`${L}.noSales`)}
        />
      ) : null}
      {params.customer === undefined ? (
        <>
          <RankCard
            title={t(`${L}.customersTop`)}
            rows={largest(customers)}
            by="amount"
            empty={t(`${L}.noSales`)}
          />
          {compared ? (
            <RankCard
              title={t(`${L}.customersDown`)}
              rows={fallen(customers)}
              by="change"
              empty={t(`${L}.nothingDown`)}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
