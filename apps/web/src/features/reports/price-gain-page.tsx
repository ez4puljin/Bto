import { TrendingUp } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import {
  ButtonRow,
  ChevronHead,
  EmptyState,
  FilterBar,
  ListCard,
  ListTable,
  SearchField,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { RecordSheet, TotalsGrid } from '@/components/record-sheet';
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
import { cn } from '@/lib/utils';
import { formatMnt, formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { useDebounced } from '@/lib/use-debounced';
import {
  type PriceGainReport,
  type PriceGainRow,
  type PriceGainSale,
  usePriceGain,
  usePriceGainSales,
} from './api';
import { type RecordPeek, PeekLink } from './books/record-peek';
import { usePeek } from './books/use-peek';
import { idParam, useRange } from './report-helpers';
import { RefreshControl, ROW_NAME, SummaryTile } from './report-kit';

/**
 * The columns on screen (ADR-0119, ADR-0201): code, name, what was sold out of older stock, all
 * sold, the old and new unit costs, the gain, the chevron. A narrower table lets go of all sold
 * first, then the code; the name, the costs and the gain stay.
 */
const COLUMNS: readonly ColumnSpec[] = [
  { key: 'code', kind: 'code', drop: 2 },
  { key: 'name', kind: 'text', weight: 3, min: 14 },
  { key: 'qty', kind: 'money', width: 7.5 },
  { key: 'soldQty', kind: 'money', width: 7.5, drop: 1 },
  { key: 'oldCost', kind: 'money', width: 7.5 },
  { key: 'newCost', kind: 'money', width: 7.5 },
  { key: 'gain', kind: 'money', width: 9.5 },
  { key: 'chevron', kind: 'chevron' },
];

/** A gain in its colour: + success, − destructive. */
function GainCell(props: { value: string; className?: string }) {
  const negative = props.value.startsWith('-');
  const zero = /^-?0(\.0+)?$/.test(props.value);
  return (
    <TableCell
      className={cn(
        'text-right font-mono font-semibold whitespace-nowrap',
        !zero && (negative ? 'text-destructive' : 'text-success'),
        props.className,
      )}
    >
      {formatMnt(props.value)}
    </TableCell>
  );
}

function Tiles({ report }: { report: PriceGainReport }) {
  const { t } = useTranslation();
  const tiles = 'reports.priceGain.tiles';
  return (
    <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4 lg:max-xl:gap-2">
      <SummaryTile
        label={t(`${tiles}.gain`)}
        value={formatTugrik(report.totals.gain)}
        hint={t(`${tiles}.gainHint`)}
      />
      <SummaryTile
        label={t(`${tiles}.loss`)}
        value={formatTugrik(report.totals.loss)}
        hint={t(`${tiles}.lossHint`)}
        tone={report.totals.loss === '0.00' ? 'default' : 'destructive'}
      />
      <SummaryTile label={t(`${tiles}.net`)} value={formatTugrik(report.totals.net)} />
      <SummaryTile label={t(`${tiles}.qty`)} value={formatQty(report.totals.qty)} />
    </div>
  );
}

function GainTable(props: { report: PriceGainReport; onOpen: (row: PriceGainRow) => void }) {
  const { t } = useTranslation();
  const columns = 'reports.priceGain.columns';
  return (
    <ListTable columns={COLUMNS}>
      <TableHeader>
        <TableRow>
          <TableHead>{t(`${columns}.code`)}</TableHead>
          <TableHead>{t(`${columns}.name`)}</TableHead>
          <TableHead className="text-right leading-tight whitespace-normal">
            {t(`${columns}.qty`)}
          </TableHead>
          <TableHead className="text-right leading-tight whitespace-normal">
            {t(`${columns}.soldQty`)}
          </TableHead>
          <TableHead className="text-right leading-tight whitespace-normal">
            {t(`${columns}.oldCost`)}
          </TableHead>
          <TableHead className="text-right leading-tight whitespace-normal">
            {t(`${columns}.newCost`)}
          </TableHead>
          <TableHead className="text-right">{t(`${columns}.gain`)}</TableHead>
          <ChevronHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {props.report.rows.map((row) => (
          <ButtonRow key={row.productId} onOpen={() => props.onOpen(row)}>
            <TableCell className="font-mono">{row.sku ?? ''}</TableCell>
            <TruncateCell text={row.name ?? ''}>
              <button type="button" className={ROW_NAME} onClick={() => props.onOpen(row)}>
                {row.name ?? t('reports.common.noName')}
              </button>
            </TruncateCell>
            <TableCell className="text-right font-mono">{formatQty(row.qty)}</TableCell>
            <TableCell className="text-right font-mono">{formatQty(row.soldQty)}</TableCell>
            <TableCell className="text-right font-mono">{formatMnt(row.oldCost)}</TableCell>
            <TableCell className="text-right font-mono">{formatMnt(row.newCost)}</TableCell>
            <GainCell value={row.gain} />
          </ButtonRow>
        ))}
        <TableRow className="font-semibold">
          <TableCell />
          <TableCell>{t('reports.common.total')}</TableCell>
          <TableCell className="text-right font-mono">
            {formatQty(props.report.totals.qty)}
          </TableCell>
          <TableCell />
          <TableCell />
          <TableCell />
          <GainCell value={props.report.totals.net} />
          <TableCell />
        </TableRow>
      </TableBody>
    </ListTable>
  );
}

/** The record a ledger document opens over the report, when it has a panel or a page. */
function peekOf(docType: string, id: number): RecordPeek | null {
  switch (docType) {
    case 'GR':
      return { kind: 'receipt', id };
    case 'ADJ':
      return { kind: 'adjustment', id };
    case 'POS':
      return { kind: 'sale', id };
    case 'SO':
      return { kind: 'order', id };
    case 'GI':
      return { kind: 'issue', id };
    case 'ST':
      return { kind: 'stocktake', id };
    default:
      return null;
  }
}

function DocLink(props: {
  docType: string;
  id: number;
  number: string | null;
  date: string;
  onOpen: (peek: RecordPeek) => void;
}) {
  const peek = peekOf(props.docType, props.id);
  const label = props.number ?? `#${props.id}`;
  return (
    <div className="leading-tight">
      {peek ? (
        <PeekLink peek={peek} onOpen={props.onOpen}>
          <span className="font-mono">{label}</span>
        </PeekLink>
      ) : (
        <span className="font-mono">{label}</span>
      )}
      <div className="text-[0.75rem] text-muted-foreground">{props.date}</div>
    </div>
  );
}

/** One product's sales: which receipt each sold unit came from, and the newest receipt then. */
function SalesSheet(props: {
  row: PriceGainRow | null;
  productId: number | null;
  range: { from: string; to: string };
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const sales = usePriceGainSales(props.productId, props.range);
  const peek = usePeek();
  const { row } = props;
  const columns = 'reports.priceGain.sales';
  const cols = 'reports.priceGain.columns';
  return (
    <RecordSheet
      open={props.productId !== null}
      onClose={props.onClose}
      title={row?.name ?? ''}
      description={t('reports.common.range', props.range)}
    >
      <div className="flex flex-col gap-4">
        {row ? (
          <TotalsGrid
            items={[
              [t(`${cols}.qty`), formatQty(row.qty)],
              [t(`${cols}.oldCost`), formatTugrik(row.oldCost)],
              [t(`${cols}.newCost`), formatTugrik(row.newCost)],
              [t(`${cols}.gain`), formatTugrik(row.gain)],
            ]}
          />
        ) : null}
        <p className="text-sm font-semibold">{t(`${columns}.title`)}</p>
        <ProblemAlert problem={problemFromError(sales.error)} onRetry={sales.refetch} />
        {sales.data && sales.data.data.length === 0 ? (
          <EmptyState title={t(`${columns}.empty`)} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t(`${columns}.sale`)}</TableHead>
                <TableHead>{t(`${columns}.source`)}</TableHead>
                <TableHead>{t(`${columns}.newReceipt`)}</TableHead>
                <TableHead className="text-right">{t(`${columns}.qty`)}</TableHead>
                <TableHead className="text-right">{t(`${columns}.oldCost`)}</TableHead>
                <TableHead className="text-right">{t(`${columns}.newCost`)}</TableHead>
                <TableHead className="text-right">{t(`${columns}.gain`)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sales.isPending ? <SkeletonRows columns={7} rows={3} /> : null}
              {sales.data?.data.map((sale: PriceGainSale, index) => (
                <TableRow key={`${sale.docType}-${sale.docId}-${sale.sourceId}-${index}`}>
                  <TableCell>
                    <DocLink
                      docType={sale.docType}
                      id={sale.docId}
                      number={sale.docNumber}
                      date={sale.date}
                      onOpen={peek.open}
                    />
                  </TableCell>
                  <TableCell>
                    <DocLink
                      docType={sale.sourceType}
                      id={sale.sourceId}
                      number={sale.sourceNumber}
                      date={sale.sourceDate}
                      onOpen={peek.open}
                    />
                  </TableCell>
                  <TableCell>
                    <DocLink
                      docType="GR"
                      id={sale.newReceiptId}
                      number={sale.newReceiptNumber}
                      date={sale.newReceiptDate}
                      onOpen={peek.open}
                    />
                  </TableCell>
                  <TableCell className="text-right font-mono">{formatQty(sale.qty)}</TableCell>
                  <TableCell className="text-right font-mono">{formatMnt(sale.oldCost)}</TableCell>
                  <TableCell className="text-right font-mono">{formatMnt(sale.newCost)}</TableCell>
                  <GainCell value={sale.gain} />
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      {peek.panel}
    </RecordSheet>
  );
}

/**
 * «Тайлан → Хуучин үнийн ашиг» (ADR-0267): the gain of selling stock bought earlier at another
 * price after a newer receipt, per product; a row opens the sales behind it.
 */
export function PriceGainPage() {
  const { t } = useTranslation();
  const [search] = useSearchParams();
  const setParam = useSetParam();
  const range = useRange();
  const [q, setQ] = useState(search.get('q') ?? '');
  const debounced = useDebounced(q.trim(), 300);
  const filter = { from: range.from, to: range.to, q: debounced || undefined };
  const report = usePriceGain(range.valid ? filter : null);
  const productId = idParam(search.get('product')) ?? null;
  const open = report.data?.rows.find((row) => row.productId === productId) ?? null;
  return (
    <div>
      <PageHeader
        title={t('reports.priceGain.title')}
        description={t('reports.priceGain.description')}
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
        <SearchField
          aria-label={t('reports.priceGain.search')}
          placeholder={t('reports.priceGain.search')}
          value={q}
          onChange={(event) => {
            setQ(event.target.value);
            setParam('q', event.target.value.trim() || null);
          }}
        />
      </FilterBar>
      <ProblemAlert problem={problemFromError(report.error)} />
      {report.data ? <Tiles report={report.data} /> : null}
      <p className="mb-3 text-[0.8125rem] text-muted-foreground">{t('reports.priceGain.how')}</p>
      <ListCard scroll>
        {report.isPending && range.valid ? (
          <Table>
            <TableBody>
              <SkeletonRows columns={7} />
            </TableBody>
          </Table>
        ) : report.data && report.data.rows.length > 0 ? (
          <GainTable
            report={report.data}
            onOpen={(row) => setParam('product', String(row.productId))}
          />
        ) : (
          <EmptyState icon={TrendingUp} title={t('reports.priceGain.empty')} />
        )}
      </ListCard>
      {report.data?.more ? (
        <p className="mt-2 text-[0.8125rem] text-muted-foreground">
          {t('reports.priceGain.more', { count: report.data.rows.length })}
        </p>
      ) : null}
      <SalesSheet
        row={open}
        productId={productId}
        range={{ from: range.from, to: range.to }}
        onClose={() => setParam('product', null)}
      />
    </div>
  );
}
