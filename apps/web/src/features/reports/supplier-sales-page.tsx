import { Factory, FileDown } from 'lucide-react';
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
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useCompany } from '@/features/company/api';
import { useOrgDetails } from '@/features/documents/storage';
import { DateRangeFilter } from '@/features/finance/date-range-filter';
import type { ColumnKind, ColumnSpec } from '@/lib/column-layout';
import { formatUbMinute } from '@/lib/dayjs';
import { saveBlob } from '@/lib/download';
import { formatMnt, formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { useAction } from '@/lib/use-action';
import {
  type SupplierSalesDocument,
  type SupplierSalesProduct,
  type SupplierSalesReport,
  useSupplierSales,
} from './api';
import { useBookOptions } from './books/book-api';
import { PeekLink, type RecordPeek } from './books/record-peek';
import { usePeek } from './books/use-peek';
import { idParam, useRange } from './report-helpers';
import { RefreshControl, ROW_NAME } from './report-kit';
import { type PdfColumn, reportPdf } from './report-pdf';

const TABS = ['repDocuments', 'repProducts', 'otherProducts', 'moves'] as const;
type Tab = (typeof TABS)[number];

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

/** The columns of each tab, on screen and on paper. */
const COLUMNS: Record<Tab, readonly Column[]> = {
  repDocuments: [
    { key: 'date', kind: 'date', mm: 20 },
    { key: 'number', kind: 'number', mm: 30 },
    { key: 'order', kind: 'number', mm: 30, drop: 1 },
    { key: 'customer', kind: 'text', mm: 70, weight: 3 },
    { key: 'lines', kind: 'count', mm: 12 },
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
};

const qtyText = (value: string) => (value === '0.000' ? '' : formatQty(value));
const moneyText = (value: string | null) => (value === null ? '' : formatMnt(value));

interface RowTexts {
  creditNote: string;
  app: string;
  unknown: string;
}

/** A tab's rows as plain text cells, the same on screen and on paper, and its total's cells. */
function tableOf(
  tab: Tab,
  report: SupplierSalesReport,
  texts: RowTexts,
): { rows: string[][]; total: string[] } {
  switch (tab) {
    case 'repDocuments':
      return {
        rows: report.repDocuments.map((doc) => [
          doc.date,
          `${doc.number ?? `#${doc.id}`}${doc.kind === 'CREDIT_NOTE' ? ` (${texts.creditNote})` : ''}`,
          doc.orderNumber ?? '',
          doc.customerName ?? '',
          String(doc.lines),
          formatMnt(doc.sales),
        ]),
        total: [String(report.repDocuments.length), '', formatMnt(report.repDocumentsTotal)],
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
        total: ['', formatMnt(report.repProductsTotals.sales)],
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
        total: ['', formatMnt(report.otherProductsTotals.sales)],
      };
    case 'moves': {
      const priced = report.moves.some((move) => move.amount !== null);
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
        total: ['', '', priced ? formatMnt(report.movesTotals.sales) : ''],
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
  };
}

/**
 * «Борлуулалт /Бараагаар/» on one product of the same days and the same order author, its documents
 * open (owner 2026-12-22 «дээр нь дарахад тайлан руу үсэрдэг»). An author the report cannot be
 * asked for (the customer app, unknown, several reps) shows as its groups by author instead.
 */
function productSalesHref(
  report: SupplierSalesReport,
  row: SupplierSalesProduct,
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

/** Where a row leads: a product to the report of its sales, a document to its panel. */
function targetOf(
  tab: Tab,
  report: SupplierSalesReport,
  index: number,
): { to: string } | { peek: RecordPeek } | null {
  switch (tab) {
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
  }
}

function documentPeek(doc: SupplierSalesDocument): RecordPeek {
  if (doc.kind === 'CREDIT_NOTE') return { kind: 'creditNote', id: doc.id };
  return doc.orderId ? { kind: 'order', id: doc.orderId } : { kind: 'invoice', id: doc.id };
}

function ReportTable(props: { tab: Tab; report: SupplierSalesReport }) {
  const { t } = useTranslation();
  const peek = usePeek();
  const texts = useRowTexts();
  const columns = COLUMNS[props.tab];
  const specs: ColumnSpec[] = [
    ...columns.map((column) => ({
      key: column.key,
      kind: column.kind,
      ...(column.weight ? { weight: column.weight } : {}),
      ...(column.drop ? { drop: column.drop } : {}),
    })),
    { key: 'chevron', kind: 'chevron' },
  ];
  const table = tableOf(props.tab, props.report, texts);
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
            const target = targetOf(props.tab, props.report, rowIndex);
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
          <TableRow className="font-semibold">
            {columns.slice(0, lead).map((column, index) => (
              <TableCell key={column.key}>{index === 0 ? t('reports.common.total') : ''}</TableCell>
            ))}
            {table.total.map((text, index) => (
              <TableCell key={index} className="text-right font-mono whitespace-nowrap">
                {text}
              </TableCell>
            ))}
            <TableCell />
          </TableRow>
        </TableBody>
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
 */
export function SupplierSalesPage() {
  const { t } = useTranslation();
  const [search] = useSearchParams();
  const setParam = useSetParam();
  const range = useRange();
  const action = useAction();
  const [busy, setBusy] = useState(false);
  const auth = useAuthState();
  const company = useCompany();
  const [org] = useOrgDetails();
  const texts = useRowTexts();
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
  const needsRep = tab === 'repDocuments' || tab === 'repProducts';
  const noPrices =
    tab === 'moves' && data !== undefined && data.moves.some((move) => move.amount === null);

  const downloadPdf = async (value: SupplierSalesReport) => {
    setBusy(true);
    await action.run(async () => {
      const table = tableOf(tab, value, texts);
      const legal = company.data;
      const registerNo = legal?.registerNo || org.registerNo;
      const orgLines = [
        legal?.legalName ?? org.name ?? t('brand.company'),
        [
          registerNo ? t(`${L}.pdf.register`, { value: registerNo }) : '',
          legal?.tin ? t(`${L}.pdf.tin`, { value: legal.tin }) : '',
        ]
          .filter(Boolean)
          .join('   '),
        org.address ?? '',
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
      facts.push([t(`${L}.pdf.section`), t(`${L}.tabs.${tab}`)]);
      const name = auth.status === 'authenticated' ? auth.me.fullName : '';
      const pdfColumns: PdfColumn[] = COLUMNS[tab].map((column) => ({
        label: t(`${L}.columns.${column.key}`),
        mm: column.mm,
        right: RIGHT.has(column.kind),
      }));
      const blob = await reportPdf({
        org: orgLines,
        title: `${t(`${L}.title`)} — ${t(`${L}.tabs.${tab}`)}`,
        facts,
        madeBy: t(`${L}.pdf.madeBy`, {
          name,
          time: formatUbMinute(new Date().toISOString()),
        }),
        columns: pdfColumns,
        rows: table.rows,
        total: { label: t('reports.common.total'), cells: table.total },
        empty: t(`${L}.empty`),
        page: (page, pages) => t(`${L}.pdf.page`, { page, pages }),
      });
      saveBlob(blob, `milko-${tab}-${value.from}-${value.to}.pdf`);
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
        <span className="text-[0.8125rem] text-muted-foreground">
          {t(`${L}.hints.${tab}`)}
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
          <ReportTable tab={tab} report={data} />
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
