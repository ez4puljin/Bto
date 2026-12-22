import { Undo2, UserX } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { ConfirmDialog } from '@/components/confirm-dialog';
import {
  EmptyState,
  FilterBar,
  FilterToggle,
  ListCard,
  ListTable,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbMinute, ubTodayDate } from '@/lib/dayjs';
import { formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import {
  type StockDecision,
  useStockDecisionMutations,
  useStockDecisions,
} from './stock-decisions-api';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * «Хариуцлага» on «Тасарсан бараа» (ADR-0395): what each person was charged in a month, for what
 * and by whom; a decision is taken back here while the month's pay is open.
 */
export function StockDecisionsList() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const thisMonth = ubTodayDate().slice(0, 7);
  const asked = params.get('month') ?? '';
  const month = MONTH.test(asked) ? asked : thisMonth;
  const everything = params.get('all') === '1';
  const list = useStockDecisions({ month, charged: !everything });
  const { cancel } = useStockDecisionMutations();
  const action = useAction();
  const [undoing, setUndoing] = useState<StockDecision | null>(null);
  const rows = list.data?.rows ?? [];
  const people = list.data?.people ?? [];
  const locked = list.data?.locked === true;
  const undo = (decision: StockDecision) =>
    void action.run(async () => {
      await cancel.mutateAsync({ key: randomUuid(), id: decision.id });
      setUndoing(null);
      toast.success(t('inventory.stockDecisions.list.undone'));
    });
  const columnSpec: ColumnSpec[] = [
    { key: 'decidedAt', kind: 'datetime', width: 11 },
    { key: 'kind', kind: 'status', width: 7 },
    { key: 'product', kind: 'text', weight: 3, min: 12 },
    { key: 'hall', kind: 'text', weight: 1, min: 7, drop: 1 },
    { key: 'facts', kind: 'text', weight: 2, min: 10, drop: 2 },
    { key: 'who', kind: 'text', weight: 2, min: 12 },
    { key: 'note', kind: 'text', weight: 2, min: 8, drop: 1 },
    { key: 'by', kind: 'text', weight: 1, min: 7, drop: 1 },
    { key: 'actions', kind: 'actions', actions: 1 },
  ];
  return (
    <>
      <FilterBar>
        <Input
          type="month"
          aria-label={t('inventory.stockDecisions.list.month')}
          className="w-44"
          value={month}
          onChange={(event) =>
            setParam('month', event.target.value === thisMonth ? null : event.target.value || null)
          }
        />
        <FilterToggle
          label={t('inventory.stockDecisions.list.everything')}
          checked={everything}
          onCheckedChange={(on) => setParam('all', on ? '1' : null)}
        />
      </FilterBar>
      {locked ? (
        <Alert className="mb-3">
          <AlertDescription>{t('inventory.stockDecisions.list.locked')}</AlertDescription>
        </Alert>
      ) : null}
      {people.length > 0 ? (
        <div className="mb-3 grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(min(100%,14rem),1fr))]">
          {people.map((person) => (
            <div key={person.userId} className="rounded-lg border bg-card px-3 py-2">
              <span className="block truncate text-sm">{person.name}</span>
              <span className="text-base font-semibold tabular-nums">
                {t('inventory.stockDecisions.minus', { amount: formatTugrik(person.total) })}
              </span>{' '}
              <span className="text-xs text-muted-foreground">
                {t('inventory.stockDecisions.list.count', { count: person.count })}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      <ProblemAlert problem={problemFromError(list.error)} onRetry={list.refetch} />
      <ListCard scroll>
        <ListTable columns={columnSpec}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('inventory.stockDecisions.list.decidedAt')}</TableHead>
              <TableHead>{t('inventory.stockDecisions.list.kind')}</TableHead>
              <TableHead>{t('inventory.stockOuts.columns.product')}</TableHead>
              <TableHead>{t('inventory.stockOuts.columns.location')}</TableHead>
              <TableHead>{t('inventory.stockDecisions.list.facts')}</TableHead>
              <TableHead>{t('inventory.stockOuts.columns.liability')}</TableHead>
              <TableHead>{t('inventory.stockDecisions.dialog.note')}</TableHead>
              <TableHead>{t('inventory.stockDecisions.list.by')}</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.isPending ? <SkeletonRows columns={columnSpec.length} /> : null}
            {rows.map((row) => (
              <DecisionRow
                key={row.id}
                row={row}
                undo={locked && row.charges.length > 0 ? null : () => setUndoing(row)}
              />
            ))}
          </TableBody>
        </ListTable>
        {!list.isPending && !list.error && rows.length === 0 ? (
          <EmptyState icon={UserX} title={t('inventory.stockDecisions.list.empty')} />
        ) : null}
      </ListCard>
      <ConfirmDialog
        open={undoing !== null}
        title={t('inventory.stockDecisions.list.undoTitle')}
        description={t('inventory.stockDecisions.list.undoText', {
          product: undoing?.productName ?? '',
        })}
        confirmLabel={t('inventory.stockDecisions.list.undo')}
        pending={cancel.isPending}
        problem={action.problem}
        onConfirm={() => (undoing ? undo(undoing) : undefined)}
        onClose={() => setUndoing(null)}
      />
    </>
  );
}

function DecisionRow(props: { row: StockDecision; undo: (() => void) | null }) {
  const { t } = useTranslation();
  const { row } = props;
  const facts =
    row.kind === 'OUTAGE'
      ? t('inventory.stockDecisions.list.outAt', {
          at: row.outAt === null ? '' : formatUbMinute(row.outAt),
        })
      : t('inventory.stockDecisions.list.excess', {
          excess: formatQty(row.facts.excess ?? '0'),
          amount: row.facts.amount ? formatTugrik(row.facts.amount) : t('common.none'),
        });
  return (
    <TableRow>
      <TableCell className="font-mono">{formatUbMinute(row.decidedAt)}</TableCell>
      <TableCell>
        <Badge variant={row.kind === 'OUTAGE' ? 'warning' : 'secondary'}>
          {t(`inventory.stockDecisions.kinds.${row.kind}`)}
        </Badge>
      </TableCell>
      <TruncateCell text={`${row.sku} ${row.productName}`}>
        <Link
          to={`/inventory/stock/${row.productId}`}
          className="text-link underline-offset-4 hover:underline"
        >
          <span className="font-mono text-muted-foreground">{row.sku}</span> {row.productName}
        </Link>
      </TruncateCell>
      <TableCell>{row.warehouseName}</TableCell>
      <TruncateCell text={facts}>{facts}</TruncateCell>
      <TableCell className="whitespace-normal">
        {row.charges.length === 0
          ? t('inventory.stockDecisions.nobody')
          : row.charges.map((charge) => (
              <span key={charge.userId} className="block">
                {charge.name}{' '}
                <span className="font-mono">
                  {t('inventory.stockDecisions.minus', { amount: formatTugrik(charge.amount) })}
                </span>
              </span>
            ))}
      </TableCell>
      <TruncateCell text={row.note ?? ''}>{row.note ?? t('common.none')}</TruncateCell>
      <TableCell>{row.decidedByName ?? t('common.none')}</TableCell>
      <TableCell>
        {props.undo ? (
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('inventory.stockDecisions.list.undoOf', { name: row.productName })}
            title={t('inventory.stockDecisions.list.undo')}
            onClick={props.undo}
          >
            <Undo2 />
          </Button>
        ) : null}
      </TableCell>
    </TableRow>
  );
}
