import { EyeOff, PackageOpen, ShoppingCart, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbMinute } from '@/lib/dayjs';
import { formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { isQty, parseCount } from './helpers';
import { type HallUnsentRow, useHallUnsent, useStockOutMutations } from './stock-outs-api';

const ALL = 'all';
/** Goods that waited this long are marked. */
const LONG_WAIT_DAYS = 7;

/** Not asked for by a hall yet, priced, with something free at home to send. */
const canOrder = (row: HallUnsentRow) =>
  row.saleReady && row.orders.length === 0 && row.suggestQty !== null;

/**
 * «Заалд гараагүй» on «Тасарсан бараа» (ADR-0390): what lies in its home warehouse and no hall ever
 * held, the longest waiting first. Ticked rows are ordered to a hall, or taken off the list when no
 * hall sells them («Заалд гаргахгүй»).
 */
export function HallUnsentList(props: { q: string }) {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const canManage = useHasPermission('pos.stockouts.order');
  const opening = params.get('opening') === '1';
  const hidden = params.get('hidden') === '1';
  const location = params.get('location') ?? ALL;
  const warehouseId = location === ALL ? undefined : Number.parseInt(location, 10);
  const report = useHallUnsent({
    ...(opening ? { opening: true } : {}),
    ...(hidden ? { hidden: true } : {}),
    ...(warehouseId !== undefined && Number.isSafeInteger(warehouseId) ? { warehouseId } : {}),
    ...(props.q ? { q: props.q } : {}),
  });
  const mutations = useStockOutMutations();
  const action = useAction();
  const [ticked, setTicked] = useState<ReadonlyMap<number, HallUnsentRow>>(new Map());
  const [typed, setTyped] = useState<ReadonlyMap<number, string>>(new Map());

  const first = report.data?.pages[0];
  const rows = report.data?.pages.flatMap((page) => page.rows) ?? [];
  const locations = first?.locations ?? [];
  const total = locations.reduce((sum, place) => sum + place.count, 0);
  const options = [ALL, ...locations.map((place) => String(place.warehouseId))];
  const allPlaces = location === ALL;
  const chosen = [...ticked.values()];
  const orderable = chosen.filter(canOrder);
  const busy = mutations.order.isPending || mutations.hallSkips.isPending;
  const qtyOf = (row: HallUnsentRow) => typed.get(row.productId) ?? row.suggestQty ?? '';

  const toggle = (row: HallUnsentRow, on: boolean) =>
    setTicked((current) => {
      const next = new Map(current);
      if (on) next.set(row.productId, row);
      else next.delete(row.productId);
      return next;
    });
  /** A filter shows other rows: nothing stays ticked out of sight. */
  const filter = (key: string, value: string | null) => {
    setTicked(new Map());
    setParam(key, value);
  };

  const order = (hallId: number) =>
    void action.run(async () => {
      const lines = orderable.map((row) => ({ row, qty: parseCount(qtyOf(row)) }));
      const wrong = lines.filter(({ qty }) => qty === null || !isQty(qty));
      if (wrong.length > 0) {
        toast.warning(
          t('inventory.stockOuts.unsent.badQty', {
            names: wrong.map(({ row }) => row.name).join(', '),
          }),
        );
        return;
      }
      const done = await mutations.order.mutateAsync({
        key: randomUuid(),
        body: {
          warehouseId: hallId,
          lines: lines.map(({ row, qty }) => ({ productId: row.productId, qty: qty ?? '1' })),
        },
      });
      setTicked(new Map());
      setTyped(new Map());
      const numbers = done.orders.map((made) => made.number ?? String(made.id)).join(', ');
      if (numbers) toast.success(t('inventory.stockOuts.order.done', { numbers }));
      else toast.info(t('inventory.stockOuts.order.none'));
      const skipped = done.alreadyOrdered + done.nothingFree + done.notSellable;
      if (skipped > 0) toast.info(t('inventory.stockOuts.order.skipped', { count: skipped }));
    });
  const setSkips = (skip: boolean) =>
    void action.run(async () => {
      const { changed } = await mutations.hallSkips.mutateAsync({
        key: randomUuid(),
        body: { productIds: chosen.map((row) => row.productId), skip },
      });
      setTicked(new Map());
      toast.success(
        t(skip ? 'inventory.stockOuts.unsent.skipped' : 'inventory.stockOuts.unsent.restored', {
          count: changed,
        }),
      );
    });

  // A tablet upright keeps the days waited, what is free and the quantity to order (ADR-0201).
  const columnSpec: ColumnSpec[] = [
    ...(canManage ? [{ key: 'check', kind: 'check' } as const] : []),
    ...(allPlaces ? [{ key: 'warehouse', kind: 'text', weight: 1, min: 8, drop: 1 } as const] : []),
    { key: 'product', kind: 'text', weight: 3, min: 12 },
    { key: 'firstReceived', kind: 'date', width: 8, drop: 2 },
    { key: 'waiting', kind: 'status', width: 7 },
    { key: 'lastReceived', kind: 'date', width: 8, drop: 1 },
    { key: 'free', kind: 'qty', width: 7 },
    { key: 'ordered', kind: 'qty', width: 7, drop: 2 },
    ...(canManage && !hidden ? [{ key: 'qty', kind: 'qty', width: 11 } as const] : []),
  ];

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {locations.length > 0 ? (
          <SegmentedControl
            name={t('inventory.stockOuts.unsent.columns.warehouse')}
            options={options}
            value={options.includes(location) ? location : ALL}
            label={(value) => {
              if (value === ALL) return t('inventory.stockOuts.allLocations', { count: total });
              const place = locations.find((item) => String(item.warehouseId) === value);
              return place
                ? t('inventory.stockOuts.location', {
                    name: place.warehouseName,
                    count: place.count,
                  })
                : value;
            }}
            onChange={(value) => filter('location', value === ALL ? null : value)}
          />
        ) : null}
        <FilterToggle
          label={t('inventory.stockOuts.unsent.opening')}
          checked={opening}
          onCheckedChange={(on) => filter('opening', on ? '1' : null)}
        />
        <FilterToggle
          label={t('inventory.stockOuts.unsent.hidden')}
          checked={hidden}
          onCheckedChange={(on) => filter('hidden', on ? '1' : null)}
        />
      </div>
      {(first?.skippedWarehouses.length ?? 0) > 0 ? (
        <p className="mb-3 text-sm text-muted-foreground">
          {t('inventory.stockOuts.unsent.skippedWarehouses', {
            names: first?.skippedWarehouses.join(', '),
          })}
        </p>
      ) : null}
      {canManage && chosen.length > 0 ? (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {hidden ? (
            <Button onClick={() => setSkips(false)} disabled={busy}>
              <Undo2 />
              {t('inventory.stockOuts.unsent.restore', { count: chosen.length })}
            </Button>
          ) : (
            <>
              {(first?.halls ?? []).map((hall) => (
                <Button
                  key={hall.warehouseId}
                  onClick={() => order(hall.warehouseId)}
                  disabled={busy || orderable.length === 0}
                >
                  <ShoppingCart />
                  {t('inventory.stockOuts.unsent.order', {
                    hall: hall.warehouseName,
                    count: orderable.length,
                  })}
                </Button>
              ))}
              <Button variant="outline" onClick={() => setSkips(true)} disabled={busy}>
                <EyeOff />
                {t('inventory.stockOuts.unsent.skip', { count: chosen.length })}
              </Button>
            </>
          )}
          <Button variant="ghost" onClick={() => setTicked(new Map())}>
            {t('inventory.stockOuts.order.clear')}
          </Button>
        </div>
      ) : null}
      <ProblemAlert problem={action.problem} />
      <ProblemAlert problem={problemFromError(report.error)} onRetry={report.refetch} />
      <ListCard scroll>
        <ListTable columns={columnSpec}>
          <TableHeader>
            <TableRow>
              {canManage ? (
                <TableHead>
                  <Checkbox
                    aria-label={t('inventory.stockOuts.unsent.selectAll')}
                    disabled={rows.length === 0}
                    checked={
                      rows.length > 0 && rows.every((row) => ticked.has(row.productId))
                        ? true
                        : chosen.length > 0
                          ? 'indeterminate'
                          : false
                    }
                    onCheckedChange={(checked) =>
                      setTicked(
                        checked === true
                          ? new Map(rows.map((row) => [row.productId, row]))
                          : new Map(),
                      )
                    }
                  />
                </TableHead>
              ) : null}
              {allPlaces ? (
                <TableHead>{t('inventory.stockOuts.unsent.columns.warehouse')}</TableHead>
              ) : null}
              <TableHead>{t('inventory.stockOuts.columns.product')}</TableHead>
              <TableHead>{t('inventory.stockOuts.unsent.columns.firstReceived')}</TableHead>
              <TableHead>{t('inventory.stockOuts.unsent.columns.waiting')}</TableHead>
              <TableHead>{t('inventory.stockOuts.unsent.columns.lastReceived')}</TableHead>
              <TableHead className="text-right">
                {t('inventory.stockOuts.unsent.columns.free')}
              </TableHead>
              <TableHead className="text-right">
                {t('inventory.stockOuts.unsent.columns.ordered')}
              </TableHead>
              {canManage && !hidden ? (
                <TableHead className="text-right">
                  {t('inventory.stockOuts.unsent.columns.qty')}
                </TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.isPending ? <SkeletonRows columns={columnSpec.length} /> : null}
            {rows.map((row) => (
              <TableRow key={row.productId}>
                {canManage ? (
                  <TableCell className="p-0 first:pl-0">
                    <label className="flex cursor-pointer items-center py-2.5 pr-3 pl-4">
                      <Checkbox
                        aria-label={t('inventory.stockOuts.order.selectRow', { name: row.sku })}
                        checked={ticked.has(row.productId)}
                        onCheckedChange={(checked) => toggle(row, checked === true)}
                      />
                    </label>
                  </TableCell>
                ) : null}
                {allPlaces ? (
                  <TruncateCell text={row.warehouseName}>{row.warehouseName}</TruncateCell>
                ) : null}
                <TruncateCell text={`${row.sku} ${row.name}`}>
                  <Link
                    to={`/inventory/stock/${row.productId}`}
                    className="text-link underline-offset-4 hover:underline"
                  >
                    <span className="font-mono text-muted-foreground">{row.sku}</span> {row.name}
                  </Link>
                </TruncateCell>
                <TableCell className="font-mono">
                  {row.firstReceivedAt === null
                    ? t('inventory.stockOuts.unsent.openingStock')
                    : formatUbMinute(row.firstReceivedAt).slice(0, 10)}
                </TableCell>
                <TableCell>
                  {row.daysWaiting === null ? (
                    t('common.none')
                  ) : (
                    <Badge variant={row.daysWaiting >= LONG_WAIT_DAYS ? 'warning' : 'secondary'}>
                      {row.daysWaiting < 1
                        ? t('inventory.stockOuts.unsent.today')
                        : t('inventory.stockOuts.unsent.days', { count: row.daysWaiting })}
                    </Badge>
                  )}
                </TableCell>
                <TableCell className="font-mono">
                  {row.lastReceivedAt === null
                    ? t('common.none')
                    : formatUbMinute(row.lastReceivedAt).slice(0, 10)}
                </TableCell>
                <TableCell className="text-right font-mono">
                  {t('inventory.qtyWithUnit', {
                    qty: formatQty(row.homeFree),
                    unit: row.unit ?? '',
                  })}
                </TableCell>
                <TableCell className="text-right font-mono">
                  <Asked row={row} />
                </TableCell>
                {canManage && !hidden ? (
                  <TableCell className="text-right">
                    {canOrder(row) ? (
                      <Input
                        aria-label={t('inventory.stockOuts.unsent.qtyOf', { name: row.name })}
                        inputMode="decimal"
                        autoComplete="off"
                        className="ml-auto w-24 text-right font-mono"
                        value={qtyOf(row)}
                        onChange={(event) => {
                          const value = event.target.value;
                          setTyped((current) => new Map(current).set(row.productId, value));
                          toggle(row, true);
                        }}
                      />
                    ) : row.orders.length > 0 ? (
                      <span className="text-muted-foreground">
                        {t('inventory.stockOuts.unsent.asked')}
                      </span>
                    ) : row.saleReady ? null : (
                      <Badge variant="outline">{t('inventory.stockOuts.unsent.noPrice')}</Badge>
                    )}
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </ListTable>
        {!report.isPending && !report.error && rows.length === 0 ? (
          <EmptyState
            icon={PackageOpen}
            title={t(
              hidden
                ? 'inventory.stockOuts.unsent.emptyHidden'
                : 'inventory.stockOuts.unsent.empty',
            )}
          />
        ) : null}
        <LoadMore query={report} />
      </ListCard>
    </>
  );
}

/** The halls' open orders that ask for the product: the quantity, then each order's number. */
function Asked({ row }: { row: HallUnsentRow }) {
  const { t } = useTranslation();
  if (row.orderedQty === null) return <>{t('common.none')}</>;
  return (
    <div className="flex flex-col items-end">
      <span>
        {t('inventory.qtyWithUnit', { qty: formatQty(row.orderedQty), unit: row.unit ?? '' })}
      </span>
      {row.orders.map((order) => (
        <Link
          key={order.id}
          to={`/sales/orders/${order.id}`}
          className="text-xs text-link underline-offset-4 hover:underline"
        >
          {order.number ?? order.id}
        </Link>
      ))}
    </div>
  );
}
