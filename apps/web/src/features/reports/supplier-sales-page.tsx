import { Factory } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { Combobox } from '@/components/combobox';
import {
  EmptyState,
  FilterBar,
  ListCard,
  ListTable,
  SegmentedControl,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { DateRangeFilter } from '@/features/finance/date-range-filter';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import {
  type SupplierSalesDocument,
  type SupplierSalesProduct,
  type SupplierSalesReport,
  useSupplierSales,
} from './api';
import { useBookOptions } from './books/book-api';
import { PeekLink } from './books/record-peek';
import { usePeek } from './books/use-peek';
import { idParam, useRange } from './report-helpers';
import { AmountCell, RefreshControl } from './report-kit';

const TABS = ['repDocuments', 'repProducts', 'otherProducts', 'store'] as const;
type Tab = (typeof TABS)[number];

const L = 'reports.supplierSales';

function QtyCell(props: { value: string }) {
  return (
    <TableCell className="text-right font-mono whitespace-nowrap">
      {props.value === '0.000' ? '' : formatQty(props.value)}
    </TableCell>
  );
}

const DOCUMENT_COLUMNS = [
  { key: 'date', kind: 'date' },
  { key: 'number', kind: 'number' },
  { key: 'order', kind: 'number', drop: 1 },
  { key: 'customer', kind: 'text', weight: 3, min: 12 },
  { key: 'lines', kind: 'count' },
  { key: 'sales', kind: 'money', width: 10 },
] as const satisfies readonly ColumnSpec[];

function DocumentsTable(props: { report: SupplierSalesReport }) {
  const { t } = useTranslation();
  const peek = usePeek();
  const open = (doc: SupplierSalesDocument) =>
    doc.kind === 'CREDIT_NOTE'
      ? { kind: 'creditNote' as const, id: doc.id }
      : doc.orderId
        ? { kind: 'order' as const, id: doc.orderId }
        : { kind: 'invoice' as const, id: doc.id };
  return (
    <>
      <ListTable columns={DOCUMENT_COLUMNS}>
        <TableHeader>
          <TableRow>
            {DOCUMENT_COLUMNS.map((column) => (
              <TableHead
                key={column.key}
                className={column.kind === 'money' || column.kind === 'count' ? 'text-right' : ''}
              >
                {t(`${L}.columns.${column.key}`)}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {props.report.repDocuments.map((doc) => (
            <TableRow key={`${doc.kind}-${doc.id}`}>
              <TableCell className="font-mono">{doc.date}</TableCell>
              <TableCell className="font-mono">
                <PeekLink peek={open(doc)} onOpen={peek.open}>
                  {doc.number ?? `#${doc.id}`}
                </PeekLink>
                {doc.kind === 'CREDIT_NOTE' ? (
                  <span className="ml-2 text-muted-foreground">{t(`${L}.creditNote`)}</span>
                ) : null}
              </TableCell>
              <TableCell className="font-mono">{doc.orderNumber ?? ''}</TableCell>
              <TruncateCell text={doc.customerName ?? ''}>{doc.customerName ?? ''}</TruncateCell>
              <TableCell className="text-right font-mono">{doc.lines}</TableCell>
              <AmountCell value={doc.sales} />
            </TableRow>
          ))}
          <TableRow className="font-semibold">
            <TableCell />
            <TableCell>{t('reports.common.total')}</TableCell>
            <TableCell />
            <TableCell>{props.report.repDocuments.length}</TableCell>
            <TableCell />
            <AmountCell value={props.report.repDocumentsTotal} />
          </TableRow>
        </TableBody>
      </ListTable>
      {peek.panel}
    </>
  );
}

type ProductColumn =
  | 'qty'
  | 'sales'
  | 'wholesaleQty'
  | 'wholesaleSales'
  | 'posQty'
  | 'posSales'
  | 'received'
  | 'transferQty'
  | 'receiptQty'
  | 'conversionQty'
  | 'hallStock';

/** The figures each product tab shows after the code, name and unit. */
const PRODUCT_FIGURES: Record<Exclude<Tab, 'repDocuments'>, readonly ProductColumn[]> = {
  repProducts: ['qty', 'sales'],
  otherProducts: ['wholesaleQty', 'wholesaleSales', 'posQty', 'posSales', 'qty', 'sales'],
  store: [
    'received',
    'transferQty',
    'receiptQty',
    'conversionQty',
    'posQty',
    'posSales',
    'hallStock',
  ],
};

const MONEY_COLUMNS = new Set<ProductColumn>(['sales', 'wholesaleSales', 'posSales']);

function figureOf(row: SupplierSalesProduct, column: ProductColumn): string {
  return column === 'received' ? row.qty : row[column];
}

function ProductsTable(props: {
  tab: Exclude<Tab, 'repDocuments'>;
  rows: readonly SupplierSalesProduct[];
  totals: SupplierSalesReport['repProductsTotals'];
}) {
  const { t } = useTranslation();
  const figures = PRODUCT_FIGURES[props.tab];
  const columns: ColumnSpec[] = [
    { key: 'code', kind: 'code' },
    { key: 'name', kind: 'text', weight: 3, min: 14 },
    { key: 'unit', kind: 'status', drop: 1 },
    ...figures.map((key): ColumnSpec =>
      MONEY_COLUMNS.has(key) ? { key, kind: 'money' } : { key, kind: 'qty' },
    ),
  ];
  const totalOf = (column: ProductColumn): string | null => {
    if (column === 'sales') return props.totals.sales;
    if (column === 'wholesaleSales') return props.totals.wholesaleSales;
    if (column === 'posSales') return props.totals.posSales;
    return null;
  };
  return (
    <ListTable columns={columns}>
      <TableHeader>
        <TableRow>
          <TableHead>{t(`${L}.columns.code`)}</TableHead>
          <TableHead>{t(`${L}.columns.name`)}</TableHead>
          <TableHead>{t(`${L}.columns.unit`)}</TableHead>
          {figures.map((key) => (
            <TableHead key={key} className="text-right leading-tight whitespace-normal">
              {t(`${L}.columns.${key}`)}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {props.rows.map((row) => (
          <TableRow key={row.productId}>
            <TableCell className="font-mono">{row.sku}</TableCell>
            <TruncateCell text={row.name}>{row.name}</TruncateCell>
            <TableCell>{row.unit ?? ''}</TableCell>
            {figures.map((key) =>
              MONEY_COLUMNS.has(key) ? (
                <AmountCell key={key} value={figureOf(row, key)} />
              ) : (
                <QtyCell key={key} value={figureOf(row, key)} />
              ),
            )}
          </TableRow>
        ))}
        <TableRow className="font-semibold">
          <TableCell />
          <TableCell>{t('reports.common.total')}</TableCell>
          <TableCell />
          {figures.map((key) => {
            const total = totalOf(key);
            return total === null ? (
              <TableCell key={key} />
            ) : (
              <AmountCell key={key} value={total} />
            );
          })}
        </TableRow>
      </TableBody>
    </ListTable>
  );
}

function TabBody(props: { tab: Tab; report: SupplierSalesReport }) {
  const { report } = props;
  switch (props.tab) {
    case 'repDocuments':
      return report.repDocuments.length ? <DocumentsTable report={report} /> : null;
    case 'repProducts':
      return report.repProducts.length ? (
        <ProductsTable
          tab="repProducts"
          rows={report.repProducts}
          totals={report.repProductsTotals}
        />
      ) : null;
    case 'otherProducts':
      return report.otherProducts.length ? (
        <ProductsTable
          tab="otherProducts"
          rows={report.otherProducts}
          totals={report.otherProductsTotals}
        />
      ) : null;
    case 'store':
      return report.storeProducts.length ? (
        <ProductsTable
          tab="store"
          rows={report.storeProducts}
          totals={report.storeProductsTotals}
        />
      ) : null;
  }
}

/**
 * «Тайлан → Милко нийлүүлэгч» (owner 2026-12-21): the supplier's rep's sales by document and by
 * product, the supplier's products sold by anyone else, and what went into the supermarket's
 * halls — for one day or a period. Milko and its rep by default; both can be changed.
 */
export function SupplierSalesPage() {
  const { t } = useTranslation();
  const [search] = useSearchParams();
  const setParam = useSetParam();
  const range = useRange();
  const tabParam = search.get('tab');
  const tab: Tab = TABS.find((value) => value === tabParam) ?? 'repDocuments';
  const supplierId = idParam(search.get('supplier'));
  const repUserId = idParam(search.get('rep'));
  const options = useBookOptions();
  const report = useSupplierSales(
    range.valid ? { from: range.from, to: range.to, supplierId, repUserId } : null,
  );
  const data = report.data;
  const shownSupplier = supplierId ?? data?.supplier?.id;
  const repNames = data?.reps.map((rep) => rep.name).join(', ') ?? '';
  const hasRows = (value: SupplierSalesReport) =>
    ({
      repDocuments: value.repDocuments.length,
      repProducts: value.repProducts.length,
      otherProducts: value.otherProducts.length,
      store: value.storeProducts.length,
    })[tab] > 0;
  const needsRep = tab === 'repDocuments' || tab === 'repProducts';
  return (
    <div>
      <PageHeader
        title={t(`${L}.title`)}
        description={t(`${L}.description`)}
        actions={<RefreshControl />}
      />
      <FilterBar>
        <DateRangeFilter
          label={t('reports.common.period')}
          fromLabel={t('reports.common.from')}
          toLabel={t('reports.common.to')}
          from={range.from}
          to={range.to}
          onFrom={(value) => setParam('from', value)}
          onTo={(value) => setParam('to', value)}
        />
        <Combobox
          aria-label={t(`${L}.supplier`)}
          value={shownSupplier ? String(shownSupplier) : ''}
          emptyLabel={t(`${L}.supplier`)}
          options={(options.data?.brands ?? []).map((brand) => ({
            value: String(brand.id),
            label: brand.name,
            ...(brand.code ? { hint: brand.code } : {}),
          }))}
          onChange={(value) => {
            setParam('supplier', value || null);
            setParam('rep', null);
          }}
        />
        <Combobox
          aria-label={t(`${L}.rep`)}
          value={repUserId ? String(repUserId) : ''}
          emptyLabel={t(`${L}.repDefault`)}
          options={(options.data?.users ?? []).map((user) => ({
            value: String(user.id),
            label: user.name,
          }))}
          onChange={(value) => setParam('rep', value || null)}
        />
      </FilterBar>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <SegmentedControl
          options={TABS}
          value={tab}
          label={(value) => t(`${L}.tabs.${value}`)}
          onChange={(value) => setParam('tab', value === 'repDocuments' ? null : value)}
        />
        <span className="text-[0.8125rem] text-muted-foreground">
          {t(`${L}.hints.${tab}`)} · {t(`${L}.netNote`)}
          {repNames ? ` · ${t(`${L}.reps`, { names: repNames })}` : ''}
        </span>
      </div>
      <ProblemAlert problem={problemFromError(report.error)} onRetry={report.refetch} />
      {data?.truncated ? (
        <p className="mb-2 text-[0.8125rem] text-warning">{t(`${L}.truncated`)}</p>
      ) : null}
      <ListCard scroll>
        {report.isPending && range.valid ? (
          <Table>
            <TableBody>
              <SkeletonRows columns={6} />
            </TableBody>
          </Table>
        ) : data && hasRows(data) ? (
          <TabBody tab={tab} report={data} />
        ) : (
          <EmptyState
            icon={Factory}
            title={
              data && !data.supplier
                ? t(`${L}.noSupplier`)
                : data && needsRep && data.reps.length === 0
                  ? t(`${L}.noRep`)
                  : t(`${L}.empty`)
            }
          />
        )}
      </ListCard>
    </div>
  );
}
