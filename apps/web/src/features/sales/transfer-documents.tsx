import { addDays, businessDate, isIsoDate } from '@tugeel/shared/time';
import { ChevronLeft, ChevronRight, Printer } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { DateInput } from '@/components/date-input';
import {
  ButtonRow,
  ChevronHead,
  EmptyState,
  FilterBar,
  ListCard,
  ListTable,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PrintFormatToggle } from '@/components/print-format-toggle';
import { ProblemAlert } from '@/components/problem-alert';
import { SelectionBar } from '@/components/selection-bar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbMinute, formatUbTime } from '@/lib/dayjs';
import { usePrintFormat } from '@/lib/print-format';
import { problemFromError } from '@/lib/problem';
import { AuthorSelect } from './author-filter';
import { printMovementPapers } from './print-jobs';
import { type TransferDocument, useTransferDocuments } from './transfer-board-api';
import { TransferDocumentDialog } from './transfer-document-dialog';
import {
  DOCUMENT_DAYS,
  documentAuthors,
  documentKey,
  hallNameOf,
  narrowDocuments,
  orderersOf,
  reprintsOf,
  warehouseNameOf,
} from './transfer-documents-rows';
import type { TransferFilters } from './transfer-rows';
import { WorkSearch } from './work-search';

const columnsFor = (at: ColumnSpec): readonly ColumnSpec[] => [
  { key: 'tick', kind: 'check' },
  at,
  { key: 'document', kind: 'text', weight: 2, min: 9 },
  { key: 'from', kind: 'text', weight: 2, min: 7 },
  { key: 'to', kind: 'text', weight: 2, min: 8, drop: 1 },
  { key: 'orderers', kind: 'text', weight: 2, min: 7 },
  { key: 'products', kind: 'count' },
  { key: 'open', kind: 'chevron' },
];
/** One day's documents need the hour alone. */
const DAY_COLUMNS = columnsFor({ key: 'at', kind: 'count' });
const DAYS_COLUMNS = columnsFor({ key: 'at', kind: 'datetime' });

/** The days of the address, today by default; the last one never before the first. */
function daysOf(params: URLSearchParams, today: string) {
  const day = (name: string) => {
    const value = params.get(name) ?? '';
    return isIsoDate(value) && value <= today ? value : null;
  };
  const from = day('docFrom') ?? today;
  const last = addDays(from, DOCUMENT_DAYS - 1);
  const asked = day('docTo');
  const to = asked === null || asked < from ? from : asked > last ? last : asked;
  return { from, to };
}

/**
 * «Өмнөх баримтууд» (ADR-0432): the movement documents of a day or of several, narrowed by the
 * hall, the warehouse and who ordered, printed again one by one or many at once, and opened to see
 * what moved, who changed it, and to put a wrong count right.
 */
export function TransferDocuments({
  filters,
  halls,
  search,
  onSearch,
  onAuthor,
  onClear,
}: {
  filters: TransferFilters;
  /** The halls' own control, the same as over the board. */
  halls: ReactNode;
  search: string;
  onSearch: (text: string) => void;
  onAuthor: (author: number | undefined) => void;
  onClear?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const [format, setFormat] = usePrintFormat();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<TransferDocument | null>(null);
  const today = businessDate();
  const { from, to } = daysOf(params, today);
  const list = useTransferDocuments(from, to);
  const warehouse = Number.parseInt(params.get('docWarehouse') ?? '', 10) || null;
  const { hall, author, q } = filters;
  const rows = useMemo(
    () => narrowDocuments(list.data?.documents ?? [], { hall, author, q, warehouse }),
    [list.data, hall, author, q, warehouse],
  );
  const authors = useMemo(
    () =>
      documentAuthors(
        narrowDocuments(list.data?.documents ?? [], { hall, author: undefined, q: '', warehouse }),
      ),
    [list.data, hall, warehouse],
  );
  const names = list.data ?? { halls: [], warehouses: [] };
  const setMany = (patch: Record<string, string | null>) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(patch)) {
          if (value === null) next.delete(key);
          else next.set(key, value);
        }
        return next;
      },
      { replace: true },
    );
  const showDays = (first: string, last: string) => {
    setTicked(new Set());
    setMany({
      docFrom: first === today ? null : first,
      docTo: last === first ? null : last,
    });
  };
  const nameOf = (doc: TransferDocument) =>
    doc.batchId !== null
      ? t('sales.batch.title', { id: doc.batchId })
      : (doc.orders[0]?.number ?? t('sales.order.draftNo', { id: doc.orders[0]?.id ?? 0 }));
  const chosen = rows.filter((doc) => ticked.has(documentKey(doc)));
  const all = rows.length > 0 && chosen.length === rows.length;
  const narrowed = warehouse !== null || onClear !== undefined;

  return (
    <>
      <FilterBar
        end={
          <>
            {list.data ? (
              <span className="text-[0.8125rem] whitespace-nowrap text-muted-foreground max-xl:hidden">
                {t('sales.transferDocuments.count', { count: rows.length })}
              </span>
            ) : null}
            <PrintFormatToggle value={format} onChange={setFormat} />
          </>
        }
      >
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon-sm"
            className="touch:size-11"
            aria-label={t('sales.transferDocuments.previousDay')}
            title={t('sales.transferDocuments.previousDay')}
            onClick={() => showDays(addDays(from, -1), addDays(from, -1))}
          >
            <ChevronLeft />
          </Button>
          <DateInput
            variant="filter"
            label={t('sales.transferDocuments.day')}
            value={from}
            max={today}
            onChange={(value) =>
              showDays(value || today, to > (value || today) ? to : value || today)
            }
          />
          <DateInput
            variant="filter"
            label={t('sales.transferDocuments.until')}
            value={to === from ? '' : to}
            min={from}
            max={today}
            onChange={(value) => showDays(from, value || from)}
          />
          <Button
            variant="outline"
            size="icon-sm"
            className="touch:size-11"
            aria-label={t('sales.transferDocuments.nextDay')}
            title={t('sales.transferDocuments.nextDay')}
            disabled={to >= today}
            onClick={() => showDays(addDays(to, 1), addDays(to, 1))}
          >
            <ChevronRight />
          </Button>
        </div>
        {halls}
        <NativeSelect
          variant="filter"
          className="field-sizing-content max-xl:max-w-40"
          aria-label={t('sales.transferDocuments.warehouse')}
          value={warehouse ?? ''}
          onChange={(event) => setMany({ docWarehouse: event.target.value || null })}
        >
          <option value="">{t('sales.transferDocuments.allWarehouses')}</option>
          {names.warehouses.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
        </NativeSelect>
        <AuthorSelect authors={authors} value={author} onChange={onAuthor} />
        <WorkSearch
          className="sm:w-52"
          label={t('sales.transferBoard.search')}
          value={search}
          onSearch={onSearch}
        />
      </FilterBar>
      <ProblemAlert problem={problemFromError(list.error)} onRetry={list.refetch} />
      {list.data?.truncated ? (
        <p className="mb-2 rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
          {t('sales.transferDocuments.truncated')}
        </p>
      ) : null}
      {list.data && rows.length === 0 ? (
        <EmptyState
          title={t(
            narrowed && list.data.documents.length > 0
              ? 'sales.transferDocuments.nothingFound'
              : 'sales.transferDocuments.empty',
          )}
          {...(narrowed && list.data.documents.length > 0
            ? {
                onClearFilters: () => {
                  onClear?.();
                  setMany({ docWarehouse: null });
                },
              }
            : {})}
        />
      ) : list.error ? null : (
        <ListCard scroll>
          <ListTable
            columns={from === to ? DAY_COLUMNS : DAYS_COLUMNS}
            aria-label={t('sales.transferDocuments.window')}
          >
            <TableHeader>
              <TableRow>
                <TableHead>
                  <Checkbox
                    aria-label={t('sales.transferDocuments.tickAll')}
                    checked={all ? true : chosen.length > 0 ? 'indeterminate' : false}
                    onCheckedChange={() => setTicked(new Set(all ? [] : rows.map(documentKey)))}
                  />
                </TableHead>
                <TableHead>{t('sales.transferDocuments.columns.at')}</TableHead>
                <TableHead>{t('sales.transferDocuments.columns.document')}</TableHead>
                <TableHead>{t('sales.transferDocuments.columns.from')}</TableHead>
                <TableHead>{t('sales.transferDocuments.columns.to')}</TableHead>
                <TableHead>{t('sales.transferDocuments.columns.orderers')}</TableHead>
                <TableHead className="text-right">
                  {t('sales.transferDocuments.columns.products')}
                </TableHead>
                <ChevronHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.isPending ? <SkeletonRows columns={DAY_COLUMNS.length} /> : null}
              {rows.map((doc) => {
                const key = documentKey(doc);
                const name = nameOf(doc);
                const source = warehouseNameOf(names, doc);
                return (
                  <ButtonRow key={key} selected={ticked.has(key)} onOpen={() => setOpen(doc)}>
                    <TableCell>
                      <Checkbox
                        aria-label={t('sales.transferDocuments.tick', { name, warehouse: source })}
                        checked={ticked.has(key)}
                        onCheckedChange={(checked) =>
                          setTicked((current) => {
                            const next = new Set(current);
                            if (checked === true) next.add(key);
                            else next.delete(key);
                            return next;
                          })
                        }
                      />
                    </TableCell>
                    <TableCell className="font-mono whitespace-nowrap">
                      {from === to ? formatUbTime(doc.movedAt) : formatUbMinute(doc.movedAt)}
                    </TableCell>
                    <TableCell>
                      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                        <button
                          type="button"
                          className="max-w-full truncate font-medium text-link hover:underline"
                          onClick={() => setOpen(doc)}
                        >
                          {name}
                        </button>
                        {doc.urgent ? (
                          <Badge variant="destructive">{t('sales.priority.urgent')}</Badge>
                        ) : null}
                        {doc.editedAt ? (
                          <Badge
                            variant="warning"
                            title={t('sales.transferDocuments.editedAt', {
                              at: formatUbMinute(doc.editedAt),
                            })}
                          >
                            {t('sales.transferDocuments.edited')}
                          </Badge>
                        ) : null}
                      </span>
                    </TableCell>
                    <TruncateCell text={source} />
                    <TruncateCell text={hallNameOf(names, doc) ?? ''} />
                    <TruncateCell text={orderersOf(doc).join(', ')} />
                    <TableCell className="text-right font-mono">{doc.products}</TableCell>
                  </ButtonRow>
                );
              })}
            </TableBody>
          </ListTable>
        </ListCard>
      )}
      <SelectionBar count={chosen.length} onClear={() => setTicked(new Set())}>
        <Button size="sm" onClick={() => printMovementPapers(reprintsOf(names, chosen), format)}>
          <Printer />
          {t('sales.transferDocuments.reprint')}
        </Button>
      </SelectionBar>
      <TransferDocumentDialog
        doc={open}
        name={open ? nameOf(open) : ''}
        names={names}
        onClose={() => setOpen(null)}
      />
    </>
  );
}
