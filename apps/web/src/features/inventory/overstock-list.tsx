import { STOCK_DECISION_LIMITS } from '@tugeel/shared/pos';
import { PackageCheck, UserX } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import {
  EmptyState,
  FilterToggle,
  ListCard,
  ListTable,
  LoadMore,
  SegmentedControl,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { SelectionBar } from '@/components/selection-bar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbMinute } from '@/lib/dayjs';
import { formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { StockDecisionDialog } from './stock-decision-dialog';
import { type OverstockRow, useOverstock, useStockDecisionMutations } from './stock-decisions-api';

const ALL = 'all';
/** Stock lasting this long is as good as unsold. */
const LONG_DAYS = 365;

const rowKey = (row: OverstockRow) => `${row.warehouseId}:${row.productId}`;

/**
 * «Илүү нөөц» on «Тасарсан бараа» (ADR-0395): what a hall holds more of than it sells in 60 days,
 * the costliest first. The floor organiser says who answers for it, or closes many as nobody's;
 * a closed product comes back only after new goods arrive.
 */
export function OverstockList(props: { q: string }) {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const decided = params.get('decided') === '1';
  const location = params.get('location') ?? ALL;
  const warehouseId = location === ALL ? undefined : Number.parseInt(location, 10);
  const report = useOverstock({
    ...(decided ? { decided: true } : {}),
    ...(warehouseId !== undefined && Number.isSafeInteger(warehouseId) ? { warehouseId } : {}),
    ...(props.q ? { q: props.q } : {}),
  });
  const { decide } = useStockDecisionMutations();
  const action = useAction();
  const [ticked, setTicked] = useState<ReadonlyMap<string, OverstockRow>>(new Map());
  const [deciding, setDeciding] = useState<OverstockRow | null>(null);

  const halls = report.data?.pages[0]?.halls ?? [];
  const rows = report.data?.pages.flatMap((page) => page.rows) ?? [];
  const total = halls.reduce((sum, hall) => sum + hall.count, 0);
  const options = [ALL, ...halls.map((hall) => String(hall.warehouseId))];
  const allPlaces = location === ALL;
  const all = rows.length > 0 && rows.every((row) => ticked.has(rowKey(row)));

  const toggle = (row: OverstockRow, on: boolean) =>
    setTicked((current) => {
      const next = new Map(current);
      if (on) next.set(rowKey(row), row);
      else next.delete(rowKey(row));
      return next;
    });
  /** A filter shows other rows: nothing stays ticked out of sight. */
  const filter = (key: string, value: string | null) => {
    setTicked(new Map());
    setParam(key, value);
  };
  const closeTicked = () =>
    void action.run(async () => {
      const chosen = [...ticked.values()];
      const items = chosen
        .slice(0, STOCK_DECISION_LIMITS.maxItems)
        .map((row) => ({ warehouseId: row.warehouseId, productId: row.productId }));
      const { skipped } = await decide.mutateAsync({
        key: randomUuid(),
        body: { kind: 'OVERSTOCK', items, charges: [], note: null },
      });
      setTicked(new Map());
      toast.success(t('inventory.stockDecisions.closed', { count: items.length - skipped }));
    });

  const columnSpec: ColumnSpec[] = [
    ...(decided ? [] : [{ key: 'check', kind: 'check' } as const]),
    ...(allPlaces ? [{ key: 'hall', kind: 'text', weight: 1, min: 7, drop: 1 } as const] : []),
    { key: 'product', kind: 'text', weight: 3, min: 12 },
    { key: 'onHand', kind: 'qty', width: 7, drop: 3 },
    { key: 'soldPerDay', kind: 'qty', width: 7, drop: 2 },
    { key: 'daysLeft', kind: 'status', width: 9 },
    { key: 'excess', kind: 'qty', width: 7, drop: 2 },
    { key: 'amount', kind: 'money', width: 8 },
    { key: 'arrivedAt', kind: 'datetime', width: 10, drop: 1 },
    { key: 'liability', kind: 'text', weight: 1, min: 9 },
  ];
  return (
    <>
      <Dialog open={deciding !== null} onOpenChange={(open) => (open ? null : setDeciding(null))}>
        {deciding ? (
          <StockDecisionDialog
            target={{
              kind: 'OVERSTOCK',
              warehouseId: deciding.warehouseId,
              warehouseName: deciding.warehouseName,
              productId: deciding.productId,
              productName: deciding.name,
              facts: [
                t('inventory.stockDecisions.overstock.pace', {
                  onHand: formatQty(deciding.onHand),
                  unit: deciding.unit ?? '',
                  sold: formatQty(deciding.soldPerDay),
                }),
                t('inventory.stockDecisions.overstock.over', {
                  excess: formatQty(deciding.excess),
                  unit: deciding.unit ?? '',
                  amount:
                    deciding.amount === null ? t('common.none') : formatTugrik(deciding.amount),
                }),
              ],
            }}
            onClose={() => setDeciding(null)}
          />
        ) : null}
      </Dialog>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {halls.length > 0 ? (
          <SegmentedControl
            name={t('inventory.stockOuts.locationLabel')}
            options={options}
            value={options.includes(location) ? location : ALL}
            label={(value) => {
              if (value === ALL) return t('inventory.stockOuts.allLocations', { count: total });
              const hall = halls.find((item) => String(item.warehouseId) === value);
              return hall
                ? t('inventory.stockDecisions.overstock.hall', {
                    name: hall.warehouseName,
                    count: hall.count,
                    amount: formatTugrik(hall.amount),
                  })
                : value;
            }}
            onChange={(value) => filter('location', value === ALL ? null : value)}
          />
        ) : null}
        <FilterToggle
          label={t('inventory.stockDecisions.overstock.decided')}
          checked={decided}
          onCheckedChange={(on) => filter('decided', on ? '1' : null)}
        />
      </div>
      <ProblemAlert
        problem={action.problem ?? problemFromError(report.error)}
        onRetry={report.refetch}
      />
      <ListCard scroll>
        <ListTable columns={columnSpec}>
          <TableHeader>
            <TableRow>
              {decided ? null : (
                <TableHead>
                  <Checkbox
                    aria-label={t('inventory.stockOuts.unsent.selectAll')}
                    disabled={rows.length === 0}
                    checked={all ? true : ticked.size > 0 ? 'indeterminate' : false}
                    onCheckedChange={(checked) =>
                      setTicked(
                        checked === true
                          ? new Map(rows.map((row) => [rowKey(row), row]))
                          : new Map(),
                      )
                    }
                  />
                </TableHead>
              )}
              {allPlaces ? (
                <TableHead>{t('inventory.stockOuts.columns.location')}</TableHead>
              ) : null}
              <TableHead>{t('inventory.stockOuts.columns.product')}</TableHead>
              <TableHead className="text-right">
                {t('inventory.stockDecisions.overstock.columns.onHand')}
              </TableHead>
              <TableHead className="text-right">
                {t('inventory.stockDecisions.overstock.columns.soldPerDay')}
              </TableHead>
              <TableHead>{t('inventory.stockDecisions.overstock.columns.daysLeft')}</TableHead>
              <TableHead className="text-right">
                {t('inventory.stockDecisions.overstock.columns.excess')}
              </TableHead>
              <TableHead className="text-right">
                {t('inventory.stockDecisions.overstock.columns.amount')}
              </TableHead>
              <TableHead>{t('inventory.stockDecisions.overstock.columns.arrivedAt')}</TableHead>
              <TableHead>{t('inventory.stockOuts.columns.liability')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.isPending ? <SkeletonRows columns={columnSpec.length} /> : null}
            {rows.map((row) => (
              <TableRow key={rowKey(row)}>
                {decided ? null : (
                  <TableCell className="p-0 first:pl-0">
                    <label className="flex cursor-pointer items-center py-2.5 pr-3 pl-4">
                      <Checkbox
                        aria-label={t('inventory.stockOuts.order.selectRow', { name: row.sku })}
                        checked={ticked.has(rowKey(row))}
                        onCheckedChange={(checked) => toggle(row, checked === true)}
                      />
                    </label>
                  </TableCell>
                )}
                {allPlaces ? <TableCell>{row.warehouseName}</TableCell> : null}
                <TruncateCell text={`${row.sku} ${row.name}`}>
                  <Link
                    to={`/inventory/stock/${row.productId}`}
                    className="text-link underline-offset-4 hover:underline"
                  >
                    <span className="font-mono text-muted-foreground">{row.sku}</span> {row.name}
                  </Link>
                </TruncateCell>
                <TableCell className="text-right font-mono">
                  {t('inventory.qtyWithUnit', { qty: formatQty(row.onHand), unit: row.unit ?? '' })}
                </TableCell>
                <TableCell className="text-right font-mono">{formatQty(row.soldPerDay)}</TableCell>
                <TableCell>
                  <Badge
                    variant={
                      row.daysLeft === null || row.daysLeft > LONG_DAYS ? 'destructive' : 'warning'
                    }
                  >
                    {row.daysLeft === null
                      ? t('inventory.stockDecisions.overstock.unsold')
                      : t('inventory.stockDecisions.overstock.days', { count: row.daysLeft })}
                  </Badge>
                </TableCell>
                <TableCell className="text-right font-mono">{formatQty(row.excess)}</TableCell>
                <TableCell className="text-right font-mono">
                  {row.amount === null ? t('common.none') : formatTugrik(row.amount)}
                </TableCell>
                <TableCell className="font-mono">
                  {row.arrivedAt === null
                    ? t('inventory.stockOuts.unsent.openingStock')
                    : formatUbMinute(row.arrivedAt)}
                </TableCell>
                <TableCell>
                  {row.decisionId === null ? (
                    <Button variant="outline" size="sm" onClick={() => setDeciding(row)}>
                      <UserX />
                      {t('inventory.stockDecisions.decide')}
                    </Button>
                  ) : (
                    <Charged names={row.charged} />
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </ListTable>
        {!report.isPending && !report.error && rows.length === 0 ? (
          <EmptyState
            icon={PackageCheck}
            title={t(
              decided
                ? 'inventory.stockDecisions.overstock.emptyDecided'
                : 'inventory.stockDecisions.overstock.empty',
            )}
          />
        ) : null}
        <LoadMore query={report} />
      </ListCard>
      <SelectionBar count={ticked.size} onClear={() => setTicked(new Map())}>
        <Button size="sm" onClick={closeTicked} disabled={decide.isPending}>
          {t('inventory.stockDecisions.nobody')}
        </Button>
      </SelectionBar>
    </>
  );
}

/** Who answers for a decided product, or that nobody does. */
export function Charged({ names }: { names: readonly string[] }) {
  const { t } = useTranslation();
  if (names.length === 0) {
    return <Badge variant="secondary">{t('inventory.stockDecisions.nobody')}</Badge>;
  }
  return (
    <div className="flex flex-wrap gap-1">
      {names.map((name) => (
        <Badge key={name} variant="outline">
          {name}
        </Badge>
      ))}
    </div>
  );
}
