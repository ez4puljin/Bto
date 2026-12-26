import { ORDER_STATUSES, type PipelineKind } from '@tugeel/shared/sales';
import { ShoppingCart } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ColumnChooser } from '@/components/column-chooser';
import {
  ButtonRow,
  ChevronHead,
  EmptyState,
  ListCard,
  ListTable,
  LoadMore,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import {
  ARCHIVED_SCOPES,
  columnTitle,
  DEFAULT_HIDDEN,
  LIST_SCOPES,
  type ListColumn,
  listColumns,
  type ListColumns,
  type ListFilters,
  listKind,
  LOCKED_COLUMNS,
} from './list-filters';
import { OrderStatusBadge, PaymentLabel } from './order-badges';
import { ordererOf } from './orderer';
import {
  type FilterQuery,
  type ListQuery,
  type SalesPipeline,
  useOrderList,
} from './pipelines-api';

/**
 * How each column shares the list's width (ADR-0119); the chevron column ends every row. A table
 * too narrow for the default set lets go of what the order's panel shows anyway (ADR-0201): first
 * how it is paid, then the stage and the delivery date. Counted in rem with the chevron's 2.25:
 * the whole set 9.5 + 11 + 7 + 8.5 + 7.25 + 8.5 + 8.5 = 62.5 (a laptop); without the payment 54 (a
 * till PC leaves 56); without the stage and the date too 39.75 (a tablet upright leaves 41).
 */
const COLUMN_SPECS: Record<ListColumn, ColumnSpec> = {
  // «20261031_0003» with the cell's padding is 9rem.
  number: { key: 'number', kind: 'number', width: 9.5 },
  customer: { key: 'customer', kind: 'text', weight: 3, min: 11 },
  stage: { key: 'stage', kind: 'text', weight: 1, drop: 2 },
  status: { key: 'status', kind: 'status' },
  deliveryDate: { key: 'deliveryDate', kind: 'date', drop: 2 },
  total: { key: 'total', kind: 'money' },
  payment: { key: 'payment', kind: 'status', drop: 1 },
  createdBy: { key: 'createdBy', kind: 'text', weight: 1 },
  channel: { key: 'channel', kind: 'text', weight: 1 },
  createdAt: { key: 'createdAt', kind: 'datetime' },
};
const CHEVRON_COLUMN: ColumnSpec = { key: 'chevron', kind: 'chevron' };

/** A column as the user's own, wider set keeps it: it never leaves. */
const staying = ({ drop: _drop, ...spec }: ColumnSpec): ColumnSpec => spec;

/** «Баганууд» of the list view, at the end of the work page's bar. */
export function ListColumnChooser({ columns, kind }: { columns: ListColumns; kind: PipelineKind }) {
  const { t } = useTranslation();
  return (
    <ColumnChooser
      keys={listColumns(kind)}
      locked={LOCKED_COLUMNS}
      label={(column) => t(`sales.work.columns.${columnTitle(column, kind)}`)}
      hidden={columns.hidden}
      toggle={columns.toggle}
      showAll={columns.showAll}
    />
  );
}

/** The list's own pills (scope, stage, status, archive), in the work page's one filter bar. */
export function ListFilterPills({
  pipeline,
  own,
  onChange,
}: {
  pipeline: SalesPipeline | null;
  own: ListFilters;
  onChange: (next: ListFilters) => void;
}) {
  const { t } = useTranslation();
  const stages = (pipeline?.stages ?? []).filter((stage) => stage.canView);
  return (
    <>
      <NativeSelect
        variant="filter"
        aria-label={t('sales.work.scope')}
        value={own.scope}
        active={own.scope !== 'PIPELINE'}
        onChange={(event) => {
          const scope = LIST_SCOPES.find((value) => value === event.target.value) ?? 'PIPELINE';
          onChange({ ...own, scope, stageId: undefined });
        }}
      >
        {LIST_SCOPES.map((scope) => (
          <option key={scope} value={scope}>
            {t(`sales.work.scopes.${scope}`)}
          </option>
        ))}
      </NativeSelect>
      {own.scope === 'PIPELINE' ? (
        <NativeSelect
          variant="filter"
          aria-label={t('sales.boards.stage')}
          value={own.stageId ?? ''}
          onChange={(event) =>
            onChange({ ...own, stageId: Number.parseInt(event.target.value, 10) || undefined })
          }
        >
          <option value="">{t('sales.work.allStages')}</option>
          {stages.map((stage) => (
            <option key={stage.id} value={stage.id}>
              {stage.name}
            </option>
          ))}
        </NativeSelect>
      ) : null}
      <NativeSelect
        variant="filter"
        aria-label={t('sales.order.status')}
        value={own.status ?? ''}
        onChange={(event) =>
          onChange({ ...own, status: ORDER_STATUSES.find((value) => value === event.target.value) })
        }
      >
        <option value="">{t('sales.orders.allStatuses')}</option>
        {ORDER_STATUSES.map((value) => (
          <option key={value} value={value}>
            {t(`sales.statuses.${value}`)}
          </option>
        ))}
      </NativeSelect>
      <NativeSelect
        variant="filter"
        aria-label={t('sales.work.archivedLabel')}
        value={own.archived}
        active={own.archived !== 'exclude'}
        onChange={(event) =>
          onChange({
            ...own,
            archived: ARCHIVED_SCOPES.find((value) => value === event.target.value) ?? 'exclude',
          })
        }
      >
        {ARCHIVED_SCOPES.map((value) => (
          <option key={value} value={value}>
            {t(`sales.work.archivedScopes.${value}`)}
          </option>
        ))}
      </NativeSelect>
    </>
  );
}

/**
 * «Жагсаалтаар» (ADR-0057 #7): the pipeline's orders (or all of them, or those in no pipeline)
 * newest first with the shared filters plus stage, status and archive (their pills sit in the work
 * page's bar); the column chooser keeps each user's columns; a click on a row opens the order
 * beside the list, its number staying the keyboard's button.
 */
export function ListView({
  pipeline,
  filters,
  own,
  columns,
  openId,
  onOpen,
  onCount,
  onClearFilters,
}: {
  pipeline: SalesPipeline | null;
  filters: FilterQuery;
  own: ListFilters;
  columns: ListColumns;
  /** The order open in the panel: its row is tinted. */
  openId?: number | null;
  /** An order opened, with the orders the list shows: the panel steps through them. */
  onOpen: (orderId: number, around: readonly number[]) => void;
  onCount?: (count: number | null) => void;
  /** Offered by the empty list while filters narrow it. */
  onClearFilters?: () => void;
}) {
  const { t } = useTranslation();
  const query: ListQuery = {
    ...filters,
    ...(own.scope === 'PIPELINE' && pipeline ? { pipeline: String(pipeline.id) } : {}),
    ...(own.scope === 'NONE' ? { pipeline: 'none' } : {}),
    ...(own.scope === 'PIPELINE' && own.stageId ? { stageId: own.stageId } : {}),
    ...(own.status ? { status: own.status } : {}),
    archived: own.archived,
  };
  const orders = useOrderList(query);
  const rows = orders.data?.pages.flatMap((page) => page.data) ?? [];
  const total = orders.data?.pages[0]?.total ?? null;
  const open = (orderId: number) =>
    onOpen(
      orderId,
      rows.map((row) => row.id),
    );
  useEffect(() => {
    onCount?.(total);
  }, [total, onCount]);
  const kind = listKind(own, pipeline);
  const visible = listColumns(kind).filter((column) => !columns.hidden.has(column));
  const shown = (column: ListColumn) => visible.includes(column);
  // The spec follows the shown columns, so the colgroup always matches the cells of a row.
  const hidden = columns.hidden;
  // Only the default set gives way on a narrow screen. A set the user widened in «Баганууд»
  // scrolls sideways as before: a column ticked there shows, and takes no other with it.
  const widened = DEFAULT_HIDDEN.some((column) => !hidden.has(column));
  const specs = useMemo(
    () => [
      ...listColumns(kind)
        .filter((column) => !hidden.has(column))
        .map((column) => (widened ? staying(COLUMN_SPECS[column]) : COLUMN_SPECS[column])),
      CHEVRON_COLUMN,
    ],
    [hidden, kind, widened],
  );
  const problem = problemFromError(orders.error);
  return (
    <>
      {problem ? (
        <div className="mb-3">
          <ProblemAlert problem={problem} />
        </div>
      ) : null}
      <ListCard scroll>
        <ListTable columns={specs}>
          <TableHeader>
            <TableRow>
              {visible.map((column) => (
                <TableHead key={column} className={column === 'total' ? 'text-right' : undefined}>
                  {t(`sales.work.columns.${columnTitle(column, kind)}`)}
                </TableHead>
              ))}
              <ChevronHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {orders.isPending ? <SkeletonRows columns={visible.length + 1} /> : null}
            {rows.map((row) => {
              const title = row.number ?? t('sales.order.draftNo', { id: row.id });
              const stage = [own.scope === 'PIPELINE' ? null : row.pipelineName, row.stageName]
                .filter(Boolean)
                .join(' · ');
              return (
                <ButtonRow key={row.id} selected={row.id === openId} onOpen={() => open(row.id)}>
                  {shown('number') ? (
                    <TableCell className="font-mono">
                      <button
                        type="button"
                        className="font-medium underline-offset-4 hover:underline"
                        onClick={() => open(row.id)}
                      >
                        {title}
                      </button>
                      {row.archivedAt ? (
                        <Badge variant="outline" className="ml-2">
                          {t('sales.work.archivedBadge')}
                        </Badge>
                      ) : null}
                    </TableCell>
                  ) : null}
                  {!shown('customer') ? null : kind === 'TRANSFER' ? (
                    <TruncateCell text={ordererOf(row, kind)} />
                  ) : (
                    <TruncateCell text={`${row.customerName} · ${row.customerCode}`}>
                      {row.customerName}
                      <span className="ml-2 font-mono text-xs text-muted-foreground">
                        {row.customerCode}
                      </span>
                    </TruncateCell>
                  )}
                  {shown('stage') ? <TruncateCell text={stage} /> : null}
                  {shown('status') ? (
                    <TableCell>
                      <OrderStatusBadge status={row.status} />
                    </TableCell>
                  ) : null}
                  {shown('deliveryDate') ? (
                    <TableCell className="font-mono">{row.deliveryDate}</TableCell>
                  ) : null}
                  {shown('total') ? (
                    <TableCell className="text-right font-mono">
                      {row.total === null ? '' : formatTugrik(row.total)}
                    </TableCell>
                  ) : null}
                  {shown('payment') ? (
                    <TableCell>
                      <PaymentLabel method={row.paymentMethod} />
                    </TableCell>
                  ) : null}
                  {shown('createdBy') ? <TableCell>{row.createdByName ?? ''}</TableCell> : null}
                  {shown('channel') ? (
                    <TableCell>{t(`sales.channels.${row.channel}`)}</TableCell>
                  ) : null}
                  {shown('createdAt') ? (
                    <TableCell className="font-mono text-muted-foreground">
                      {formatUbDateTime(Date.parse(row.createdAt))}
                    </TableCell>
                  ) : null}
                </ButtonRow>
              );
            })}
          </TableBody>
        </ListTable>
        {!orders.isPending && rows.length === 0 ? (
          <EmptyState
            icon={ShoppingCart}
            title={t('sales.orders.empty')}
            onClearFilters={onClearFilters}
          />
        ) : null}
        <LoadMore query={orders} />
      </ListCard>
    </>
  );
}
