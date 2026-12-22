import { Factory, FileDown, History } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useAuthState } from '@/app/auth-context';
import { Combobox } from '@/components/combobox';
import {
  ButtonRow,
  ChevronHead,
  EmptyState,
  FilterBar,
  LinkRow,
  ListCard,
  ListTable,
  SegmentedControl,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useOrganisation } from '@/features/company/api';
import { DateRangeFilter } from '@/features/finance/date-range-filter';
import type { ColumnKind, ColumnSpec } from '@/lib/column-layout';
import { formatUbMinute } from '@/lib/dayjs';
import { saveBlob } from '@/lib/download';
import { formatCount, formatMnt, formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { useAction } from '@/lib/use-action';
import {
  type SupplierSalesDocument,
  type SupplierSalesProduct,
  type SupplierSalesReport,
  useRecordSupplierSalesPdf,
  useSupplierSales,
} from './api';
import { useBookOptions } from './books/book-api';
import { PeekLink, type RecordPeek } from './books/record-peek';
import { usePeek } from './books/use-peek';
import { addMoney } from './books/book-format';
import { idParam, useRange } from './report-helpers';
import { RefreshControl, ROW_NAME } from './report-kit';
import { type PdfColumn, reportPdf } from './report-pdf';
import { SupplierSalesHistory } from './supplier-sales-history';
import { type ProductSum, sumByProduct } from './supplier-sales-sums';

const TABS = ['repDocuments', 'repProducts', 'otherProducts', 'moves'] as const;
type Tab = (typeof TABS)[number];
/** What the table shows: a tab, or a tab's rows summed into one per product (owner 2026-12-22). */
type View = Tab | 'otherProductsSum' | 'movesSum';

/** The tabs that can be summed: ХТ enters each product once, with its whole count, in Milko's own ERP. */
function viewOf(tab: Tab, byProduct: boolean): View {
  if (!byProduct) return tab;
  return tab === 'otherProducts' ? 'otherProductsSum' : tab === 'moves' ? 'movesSum' : tab;
}
const SUMMABLE = ['otherProducts', 'moves'] as const;
const ROWS = ['each', 'byProduct'] as const;

type ColumnKey =
  | 'date'
  | 'number'
  | 'order'
  | 'customer'
  | 'lines'
  | 'sales'
  | 'creator'
  | 'code'
  | 'name'
  | 'unit'
  | 'qty'
  | 'from'
  | 'to'
  | 'confirmedQty'
  | 'unitPrice'
  | 'avgPrice'
  | 'amount';

interface Column {
  key: ColumnKey;
  kind: ColumnKind;
  /** On paper, in mm (shared in proportion over the page). */
  mm: number;
  weight?: number;
  drop?: number;
}

const L = 'reports.supplierSales' as const;
const RIGHT = new Set<ColumnKind>(['money', 'qty', 'count']);

/** The columns of each view, on screen and on paper. */
const COLUMNS: Record<View, readonly Column[]> = {
  repDocuments: [
    { key: 'date', kind: 'date', mm: 20 },
    { key: 'number', kind: 'number', mm: 30 },
    { key: 'order', kind: 'number', mm: 30, drop: 1 },
    { key: 'customer', kind: 'text', mm: 56, weight: 3 },
    { key: 'lines', kind: 'count', mm: 12 },
    { key: 'qty', kind: 'qty', mm: 16 },
    { key: 'sales', kind: 'money', mm: 26 },
  ],
  repProducts: [
    { key: 'code', kind: 'code', mm: 24 },
    { key: 'name', kind: 'text', mm: 90, weight: 3 },
    { key: 'unit', kind: 'status', mm: 16, drop: 1 },
    { key: 'qty', kind: 'qty', mm: 24 },
    { key: 'sales', kind: 'money', mm: 30 },
  ],
  otherProducts: [
    { key: 'creator', kind: 'text', mm: 40, weight: 2 },
    { key: 'code', kind: 'code', mm: 22 },
    { key: 'name', kind: 'text', mm: 66, weight: 3 },
    { key: 'unit', kind: 'status', mm: 14, drop: 1 },
    { key: 'qty', kind: 'qty', mm: 18 },
    { key: 'sales', kind: 'money', mm: 26 },
  ],
  moves: [
    { key: 'date', kind: 'date', mm: 18 },
    { key: 'number', kind: 'number', mm: 26 },
    { key: 'from', kind: 'text', mm: 24, drop: 2 },
    { key: 'to', kind: 'text', mm: 20, drop: 1 },
    { key: 'code', kind: 'code', mm: 18 },
    { key: 'name', kind: 'text', mm: 48, weight: 3 },
    { key: 'unit', kind: 'status', mm: 11, drop: 1 },
    { key: 'confirmedQty', kind: 'qty', mm: 16 },
    { key: 'unitPrice', kind: 'money', mm: 20 },
    { key: 'amount', kind: 'money', mm: 24 },
  ],
  otherProductsSum: [
    { key: 'code', kind: 'code', mm: 24 },
    { key: 'name', kind: 'text', mm: 90, weight: 3 },
    { key: 'unit', kind: 'status', mm: 16, drop: 1 },
    { key: 'qty', kind: 'qty', mm: 24 },
    { key: 'sales', kind: 'money', mm: 30 },
  ],
  movesSum: [
    { key: 'code', kind: 'code', mm: 24 },
    { key: 'name', kind: 'text', mm: 76, weight: 3 },
    { key: 'unit', kind: 'status', mm: 14, drop: 1 },
    { key: 'confirmedQty', kind: 'qty', mm: 22 },
    { key: 'avgPrice', kind: 'money', mm: 24 },
    { key: 'amount', kind: 'money', mm: 26 },
  ],
};

const qtyText = (value: string) => (value === '0.000' ? '' : formatQty(value));
const moneyText = (value: string | null) => (value === null ? '' : formatMnt(value));

interface RowTexts {
  creditNote: string;
  app: string;
  unknown: string;
  documents: (count: number) => string;
  products: (count: number) => string;
  rows: (count: number) => string;
}

const otherSums = (report: SupplierSalesReport): ProductSum[] =>
  sumByProduct(report.otherProducts.map((row) => ({ ...row, amount: row.sales })));

/** A total stays empty when a row has no amount: the rest would read as the whole. */
const sumOf = (amounts: readonly (string | null)[]): string | null =>
  amounts.reduce<string | null>((sum, amount) => addMoney(sum, amount), '0');

/**
 * A view's rows as plain text cells, the same on screen and on paper; the total's cells under the
 * last columns, and how many rows it adds up (owner 2026-12-22 «нийт тоо хамгийн доор»).
 */
function tableOf(
  view: View,
  report: SupplierSalesReport,
  texts: RowTexts,
): { rows: string[][]; total: string[]; count: string } {
  switch (view) {
    case 'repDocuments':
      return {
        rows: report.repDocuments.map((doc) => [
          doc.date,
          `${doc.number ?? `#${doc.id}`}${doc.kind === 'CREDIT_NOTE' ? ` (${texts.creditNote})` : ''}`,
          doc.orderNumber ?? '',
          doc.customerName ?? '',
          String(doc.lines),
          qtyText(doc.qty),
          formatMnt(doc.sales),
        ]),
        total: [
          String(report.repDocuments.reduce((sum, doc) => sum + doc.lines, 0)),
          formatQty(report.repDocumentsQty),
          formatMnt(report.repDocumentsTotal),
        ],
        count: texts.documents(report.repDocuments.length),
      };
    case 'repProducts':
      return {
        rows: report.repProducts.map((row) => [
          row.sku,
          row.name,
          row.unit ?? '',
          qtyText(row.qty),
          formatMnt(row.sales),
        ]),
        total: [formatQty(report.repProductsTotals.qty), formatMnt(report.repProductsTotals.sales)],
        count: texts.products(report.repProducts.length),
      };
    case 'otherProducts':
      return {
        rows: report.otherProducts.map((row) => [
          row.app ? texts.app : (row.creatorName ?? texts.unknown),
          row.sku,
          row.name,
          row.unit ?? '',
          qtyText(row.qty),
          formatMnt(row.sales),
        ]),
        total: [
          formatQty(report.otherProductsTotals.qty),
          formatMnt(report.otherProductsTotals.sales),
        ],
        count: texts.rows(report.otherProducts.length),
      };
    case 'moves': {
      return {
        rows: report.moves.map((move) => [
          move.date,
          move.number ?? `#${move.transferId}`,
          move.sourceWarehouse ?? '',
          move.destWarehouse ?? '',
          move.sku,
          move.name,
          move.unit ?? '',
          qtyText(move.qty),
          moneyText(move.unitPrice),
          moneyText(move.amount),
        ]),
        total: [
          formatQty(report.movesTotals.qty),
          '',
          moneyText(sumOf(report.moves.map((move) => move.amount))),
        ],
        count: texts.rows(report.moves.length),
      };
    }
    case 'otherProductsSum':
      return {
        rows: otherSums(report).map((row) => [
          row.sku,
          row.name,
          row.unit ?? '',
          qtyText(row.qty),
          moneyText(row.amount),
        ]),
        total: [
          formatQty(report.otherProductsTotals.qty),
          formatMnt(report.otherProductsTotals.sales),
        ],
        count: texts.products(otherSums(report).length),
      };
    case 'movesSum': {
      const sums = sumByProduct(report.moves);
      return {
        rows: sums.map((row) => [
          row.sku,
          row.name,
          row.unit ?? '',
          qtyText(row.qty),
          moneyText(row.avgPrice),
          moneyText(row.amount),
        ]),
        total: [
          formatQty(report.movesTotals.qty),
          '',
          moneyText(sumOf(sums.map((row) => row.amount))),
        ],
        count: texts.products(sums.length),
      };
    }
  }
}

function rowCount(tab: Tab, report: SupplierSalesReport): number {
  return {
    repDocuments: report.repDocuments.length,
    repProducts: report.repProducts.length,
    otherProducts: report.otherProducts.length,
    moves: report.moves.length,
  }[tab];
}

function useRowTexts(): RowTexts {
  const { t } = useTranslation();
  return {
    creditNote: t(`${L}.creditNote`),
    app: t(`${L}.customerApp`),
    unknown: t(`${L}.unknownCreator`),
    documents: (count) => t(`${L}.totals.documents`, { n: formatCount(count) }),
    products: (count) => t(`${L}.totals.products`, { n: formatCount(count) }),
    rows: (count) => t(`${L}.totals.rows`, { n: formatCount(count) }),
  };
}

/**
 * «Борлуулалт /Бараагаар/» on one product of the same days and the same order author, its documents
 * open (owner 2026-12-22 «дээр нь дарахад тайлан руу үсэрдэг»). An author the report cannot be
 * asked for (the customer app, unknown, several reps) shows as its groups by author instead.
 */
function productSalesHref(
  report: SupplierSalesReport,
  row: Pick<SupplierSalesProduct, 'productId' | 'sku' | 'name'>,
  authorId: number | null,
): string {
  const params = new URLSearchParams({
    from: report.from,
    to: report.to,
    src: 'WHOLESALE',
    pr: String(row.productId),
    prn: `${row.sku} - ${row.name}`,
    dt: '1',
  });
  if (authorId) params.set('rep', String(authorId));
  else params.set('by', 'user');
  return `/reports/product-sales?${params.toString()}`;
}

/** «Бараа материал баримтаар» on one product's transfers of the same days. */
function productMovesHref(report: SupplierSalesReport, row: ProductSum): string {
  const params = new URLSearchParams({
    from: report.from,
    to: report.to,
    t: 'TR',
    pr: String(row.productId),
    prn: `${row.sku} - ${row.name}`,
    dt: '1',
  });
  return `/reports/stock-documents?${params.toString()}`;
}

/** Where a row leads: a product to the report of its sales, a document to its panel. */
function targetOf(
  view: View,
  report: SupplierSalesReport,
  index: number,
): { to: string } | { peek: RecordPeek } | null {
  switch (view) {
    case 'repDocuments': {
      const doc = report.repDocuments[index];
      return doc ? { peek: documentPeek(doc) } : null;
    }
    case 'repProducts': {
      const row = report.repProducts[index];
      const only = report.reps.length === 1 ? (report.reps[0]?.id ?? null) : null;
      return row ? { to: productSalesHref(report, row, only) } : null;
    }
    case 'otherProducts': {
      const row = report.otherProducts[index];
      return row ? { to: productSalesHref(report, row, row.app ? null : row.creatorId) } : null;
    }
    case 'moves': {
      const move = report.moves[index];
      return move ? { peek: { kind: 'transfer', id: move.transferId } } : null;
    }
    case 'otherProductsSum': {
      const row = otherSums(report)[index];
      return row ? { to: productSalesHref(report, row, null) } : null;
    }
    case 'movesSum': {
      const row = sumByProduct(report.moves)[index];
      return row ? { to: productMovesHref(report, row) } : null;
    }
  }
}

function documentPeek(doc: SupplierSalesDocument): RecordPeek {
  if (doc.kind === 'CREDIT_NOTE') return { kind: 'creditNote', id: doc.id };
  return doc.orderId ? { kind: 'order', id: doc.orderId } : { kind: 'invoice', id: doc.id };
}

function ReportTable(props: { view: View; report: SupplierSalesReport }) {
  const { t } = useTranslation();
  const peek = usePeek();
  const texts = useRowTexts();
  const columns = COLUMNS[props.view];
  const specs: ColumnSpec[] = [
    ...columns.map((column) => ({
      key: column.key,
      kind: column.kind,
      ...(column.weight ? { weight: column.weight } : {}),
      ...(column.drop ? { drop: column.drop } : {}),
    })),
    { key: 'chevron', kind: 'chevron' },
  ];
  const table = tableOf(props.view, props.report, texts);
  /** A cell on screen: a document's number and a product's name open what the row opens. */
  const cell = (target: ReturnType<typeof targetOf>, index: number, text: string): ReactNode => {
    const column = columns[index];
    if (!column) return null;
    if (target && 'peek' in target && column.key === 'number') {
      return (
        <TableCell key={column.key} className="font-mono">
          <PeekLink peek={target.peek} onOpen={peek.open}>
            {text}
          </PeekLink>
        </TableCell>
      );
    }
    if (target && 'to' in target && column.key === 'name') {
      return (
        <TruncateCell key={column.key} text={text}>
          <Link to={target.to} className={ROW_NAME}>
            {text}
          </Link>
        </TruncateCell>
      );
    }
    if (column.kind === 'text') {
      return (
        <TruncateCell key={column.key} text={text}>
          {text}
        </TruncateCell>
      );
    }
    const mono = column.kind !== 'status';
    const right = RIGHT.has(column.kind);
    return (
      <TableCell
        key={column.key}
        className={`${mono ? 'font-mono' : ''} ${right ? 'text-right whitespace-nowrap' : ''}`}
      >
        {text}
      </TableCell>
    );
  };
  const lead = columns.length - table.total.length;
  return (
    <>
      <ListTable columns={specs}>
        <TableHeader>
          <TableRow>
            {columns.map((column) => (
              <TableHead
                key={column.key}
                className={
                  RIGHT.has(column.kind) ? 'text-right leading-tight whitespace-normal' : ''
                }
              >
                {t(`${L}.columns.${column.key}`)}
              </TableHead>
            ))}
            <ChevronHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {table.rows.map((texts, rowIndex) => {
            const target = targetOf(props.view, props.report, rowIndex);
            const cells = texts.map((text, index) => cell(target, index, text));
            if (!target) return <TableRow key={rowIndex}>{cells}</TableRow>;
            return 'to' in target ? (
              <LinkRow key={rowIndex} to={target.to}>
                {cells}
              </LinkRow>
            ) : (
              <ButtonRow key={rowIndex} onOpen={() => peek.open(target.peek)}>
                {cells}
              </ButtonRow>
            );
          })}
        </TableBody>
        <TableFooter className="sticky bottom-0 z-10 bg-card font-semibold shadow-[0_-1px_0_var(--border)]">
          <TableRow>
            {columns.slice(0, lead).map((column, index) => (
              <TableCell key={column.key} className="overflow-visible! whitespace-nowrap">
                {index === 0 ? table.count : ''}
              </TableCell>
            ))}
            {table.total.map((text, index) => (
              <TableCell key={index} className="text-right font-mono whitespace-nowrap">
                {text}
              </TableCell>
            ))}
            <TableCell />
          </TableRow>
        </TableFooter>
      </ListTable>
      {peek.panel}
    </>
  );
}

/**
 * «Тайлан → Милко нийлүүлэгч» (owner 2026-12-21): the supplier's rep's sales by document and by
 * product, the supplier's products sold through anyone else's orders (by who wrote the order),
 * and its transfers into the supermarket's halls at their unit price — for one day or a period,
 * each tab also as a PDF with the organisation, the conditions and who made it. No till sales.
 * The last two can be summed by product, and every downloaded PDF is kept in a history (2026-12-22).
 */
export function SupplierSalesPage() {
  const { t } = useTranslation();
  const [search] = useSearchParams();
  const setParam = useSetParam();
  const range = useRange();
  const action = useAction();
  const [busy, setBusy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const recordPdf = useRecordSupplierSalesPdf();
  const auth = useAuthState();
  const org = useOrganisation();
  const texts = useRowTexts();
  const tabParam = search.get('tab');
  const tab: Tab = TABS.find((value) => value === tabParam) ?? 'repDocuments';
  const summable = SUMMABLE.find((value) => value === tab);
  const byProduct = summable !== undefined && search.get('sum') === '1';
  const view = viewOf(tab, byProduct);
  const supplierId = idParam(search.get('supplier'));
  const repUserId = idParam(search.get('rep'));
  const options = useBookOptions();
  const report = useSupplierSales(
    range.valid ? { from: range.from, to: range.to, supplierId, repUserId } : null,
  );
  const data = report.data;
  const shownSupplier = supplierId ?? data?.supplier?.id;
  const repNames = data?.reps.map((rep) => rep.name).join(', ') ?? '';
  const needsRep = tab === 'repDocuments' || tab === 'repProducts';
  const noPrices =
    tab === 'moves' && data !== undefined && data.moves.some((move) => move.amount === null);

  const downloadPdf = async (value: SupplierSalesReport) => {
    setBusy(true);
    await action.run(async () => {
      const table = tableOf(view, value, texts);
      const orgLines = [
        org.name,
        [
          org.registerNo ? t(`${L}.pdf.register`, { value: org.registerNo }) : '',
          org.tin ? t(`${L}.pdf.tin`, { value: org.tin }) : '',
        ]
          .filter(Boolean)
          .join('   '),
        org.address,
        [
          org.phone ? t(`${L}.pdf.phone`, { value: org.phone }) : '',
          org.email ? t(`${L}.pdf.email`, { value: org.email }) : '',
        ]
          .filter(Boolean)
          .join('   '),
      ];
      const period =
        value.from === value.to
          ? value.from
          : t('reports.common.range', { from: value.from, to: value.to });
      const facts: [string, string][] = [
        [t(`${L}.pdf.period`), period],
        [t(`${L}.supplier`), value.supplier?.name ?? ''],
      ];
      if (value.reps.length) facts.push([t(`${L}.rep`), repNames]);
      const section = `${t(`${L}.tabs.${tab}`)}${byProduct ? ` (${t(`${L}.history.summed`)})` : ''}`;
      facts.push([t(`${L}.pdf.section`), section]);
      if (tab !== 'moves') facts.push([t(`${L}.pdf.amounts`), t(`${L}.pdf.withVat`)]);
      if (value.truncated) facts.push([t(`${L}.pdf.warning`), t(`${L}.truncated`)]);
      const name = auth.status === 'authenticated' ? auth.me.fullName : '';
      const pdfColumns: PdfColumn[] = COLUMNS[view].map((column) => ({
        label: t(`${L}.columns.${column.key}`),
        mm: column.mm,
        right: RIGHT.has(column.kind),
      }));
      const blob = await reportPdf({
        org: orgLines,
        title: `${t(`${L}.title`)} — ${section}`,
        facts,
        madeBy: t(`${L}.pdf.madeBy`, {
          name,
          time: formatUbMinute(new Date().toISOString()),
        }),
        columns: pdfColumns,
        rows: table.rows,
        total: { label: table.count, cells: table.total },
        empty: t(`${L}.empty`),
        page: (page, pages) => t(`${L}.pdf.page`, { page, pages }),
      });
      // Into the history first: a file nobody can find there is never handed out.
      await recordPdf.mutateAsync({
        from: value.from,
        to: value.to,
        tab,
        byProduct,
        ...(shownSupplier ? { supplierId: shownSupplier } : {}),
        ...(repUserId ? { repUserId } : {}),
      });
      saveBlob(blob, `milko-${tab}${byProduct ? '-niilber' : ''}-${value.from}-${value.to}.pdf`);
    });
    setBusy(false);
  };

  return (
    <div>
      <PageHeader
        title={t(`${L}.title`)}
        description={t(`${L}.description`)}
        actions={
          <>
            <RefreshControl />
            <Button
              variant="outline"
              size="sm"
              disabled={!data || busy}
              onClick={() => {
                if (data) void downloadPdf(data);
              }}
            >
              <FileDown />
              {t(`${L}.pdf.download`)}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setHistoryOpen(true)}>
              <History />
              {t(`${L}.history.open`)}
            </Button>
          </>
        }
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
        {summable ? (
          <SegmentedControl
            options={ROWS}
            value={byProduct ? 'byProduct' : 'each'}
            label={(value) => t(`${L}.rows.${value}`)}
            onChange={(value) => setParam('sum', value === 'byProduct' ? '1' : null)}
          />
        ) : null}
        <span className="text-[0.8125rem] text-muted-foreground">
          {summable && byProduct ? t(`${L}.sumHints.${summable}`) : t(`${L}.hints.${tab}`)}
          {tab === 'moves' ? '' : ` · ${t(`${L}.netNote`)}`}
          {repNames && tab !== 'moves' ? ` · ${t(`${L}.reps`, { names: repNames })}` : ''}
        </span>
      </div>
      <ProblemAlert
        problem={action.problem ?? problemFromError(report.error)}
        onRetry={report.refetch}
      />
      {data?.truncated ? (
        <p className="mb-2 text-[0.8125rem] text-warning">{t(`${L}.truncated`)}</p>
      ) : null}
      {noPrices ? (
        <p className="mb-2 text-[0.8125rem] text-muted-foreground">{t(`${L}.noPrices`)}</p>
      ) : null}
      <ListCard scroll>
        {report.isPending && range.valid ? (
          <Table>
            <TableBody>
              <SkeletonRows columns={6} />
            </TableBody>
          </Table>
        ) : data && rowCount(tab, data) > 0 ? (
          <ReportTable view={view} report={data} />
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
      <SupplierSalesHistory open={historyOpen} onOpenChange={setHistoryOpen} />
    </div>
  );
}
