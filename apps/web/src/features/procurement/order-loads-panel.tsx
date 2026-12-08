import { Decimal } from '@tugeel/shared/money';
import { Boxes, Flame, Truck as TruckIcon, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, FilterToggle, LoadMore, SearchField } from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatCount, formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { cn } from '@/lib/utils';
import {
  type LoadLine,
  type PurchaseOrderDetail,
  type PurchaseOrderLoad,
  type PurchaseOrderSupplier,
  type StockUrgency,
  useLoadLines,
  usePurchaseOrderMutations,
  useTrucks,
} from './api';
import { TruckDialog } from './trucks-page';
import { TruckFigures } from './delivery-time';
import { loadLabel } from './order-format';

/** What rides on a load, summed per supplier from its items. */
interface LoadRider {
  supplier: PurchaseOrderSupplier;
  boxes: Decimal;
  /** Not every ordered box of the supplier is on this load. */
  partial: boolean;
}

function ridersOf(
  load: PurchaseOrderLoad,
  suppliers: ReadonlyMap<number, PurchaseOrderSupplier>,
): LoadRider[] {
  const sums = new Map<number, Decimal>();
  for (const item of load.items) {
    sums.set(item.supplierId, (sums.get(item.supplierId) ?? new Decimal(0)).plus(item.qty));
  }
  return [...sums.entries()].flatMap(([supplierId, boxes]) => {
    const supplier = suppliers.get(supplierId);
    if (!supplier) return [];
    return [{ supplier, boxes, partial: boxes.lt(supplier.boxes) }];
  });
}

/**
 * The trucks named on the order and what rides on each (ADR-0121, by line since ADR-0122):
 * «Машин нэмэх» makes a load from an active truck (or a new one); the unassigned suppliers below
 * go on a load whole from their row, or line by line through «Бараагаар хуваарилах»; a load's row
 * takes a supplier off; a load can be taken off the order (what rode on it freed).
 */
export function LoadsPanel({
  detail,
  canManage,
}: {
  detail: PurchaseOrderDetail;
  canManage: boolean;
}) {
  const { t } = useTranslation();
  const mutations = usePurchaseOrderMutations();
  const trucks = useTrucks(canManage);
  const action = useAction();
  const [creating, setCreating] = useState(false);
  const [linesOf, setLinesOf] = useState<PurchaseOrderLoad | null>(null);
  // Every active truck; one already on the order goes again as its next trip (ADR-0308).
  const tripsOf = new Map<number, number>();
  for (const load of detail.loads) {
    tripsOf.set(load.truckId, Math.max(tripsOf.get(load.truckId) ?? 0, load.trip));
  }
  const candidates = trucks.data ?? [];
  const bySupplier = new Map(detail.suppliers.map((supplier) => [supplier.supplierId, supplier]));
  const zero = new Decimal(0);
  const unassigned = detail.suppliers
    .filter((supplier) => supplier.lineCount > 0)
    .map((supplier) => ({
      supplier,
      remaining: new Decimal(supplier.boxes).minus(supplier.loadedBoxes),
    }))
    .filter((entry) => entry.remaining.gt(0));
  const remainingBoxes = unassigned.reduce((sum, entry) => sum.plus(entry.remaining), zero);
  const busy =
    mutations.addLoad.isPending ||
    mutations.removeLoad.isPending ||
    mutations.assignLoad.isPending ||
    mutations.setLoadLines.isPending;

  const addTruck = (truckId: number, name: string) =>
    void action.run(async () => {
      await mutations.addLoad.mutateAsync({ key: randomUuid(), id: detail.id, truckId });
      toast.success(t('procurement.overview.loadAdded', { name }));
    });
  const removeLoad = (load: PurchaseOrderLoad) =>
    void action.run(async () => {
      await mutations.removeLoad.mutateAsync({ id: detail.id, loadId: load.id });
      toast.success(t('procurement.overview.loadRemoved', { name: loadLabel(t, load) }));
    });
  const assign = (supplierId: number, loadId: number | null) =>
    void action.run(async () => {
      await mutations.assignLoad.mutateAsync({ id: detail.id, supplierId, loadId });
    });
  const takeOff = (load: PurchaseOrderLoad, supplierId: number) =>
    void action.run(async () => {
      await mutations.setLoadLines.mutateAsync({
        id: detail.id,
        loadId: load.id,
        lines: load.items
          .filter((item) => item.supplierId === supplierId)
          .map((item) => ({ supplierId, productId: item.productId, qty: '0' })),
      });
    });

  return (
    <aside className="flex w-full flex-col gap-3 xl:w-[26rem] xl:shrink-0">
      <div className="flex flex-wrap items-center gap-2">
        <TruckIcon aria-hidden className="size-4 text-muted-foreground" />
        <h2 className="text-[0.9375rem] font-semibold">{t('procurement.overview.loads')}</h2>
        <span className="font-mono text-[0.8125rem] text-muted-foreground">
          {formatCount(detail.loads.length)}
        </span>
        {canManage ? (
          <NativeSelect
            variant="filter"
            className="ml-auto"
            aria-label={t('procurement.overview.addTruck')}
            value=""
            disabled={busy}
            onChange={(event) => {
              const value = event.target.value;
              if (value === 'new') setCreating(true);
              else if (value !== '') {
                const truck = candidates.find((candidate) => String(candidate.id) === value);
                if (truck) {
                  const trip = (tripsOf.get(truck.id) ?? 0) + 1;
                  addTruck(truck.id, loadLabel(t, { truckName: truck.name, trip }));
                }
              }
            }}
          >
            <option value="">{t('procurement.overview.addTruck')}</option>
            {candidates.map((truck) => {
              const trips = tripsOf.get(truck.id) ?? 0;
              const name = truck.plate ? `${truck.name} (${truck.plate})` : truck.name;
              return (
                <option key={truck.id} value={truck.id}>
                  {trips > 0 ? t('procurement.overview.nextTrip', { name, trip: trips + 1 }) : name}
                </option>
              );
            })}
            <option value="new">{t('procurement.overview.newTruck')}</option>
          </NativeSelect>
        ) : null}
      </div>
      <ProblemAlert problem={action.problem} />
      {detail.loads.length === 0 ? (
        <section className="rounded-xl bg-card shadow-card ring-1 ring-black/[0.06]">
          <EmptyState
            icon={TruckIcon}
            title={t(
              canManage ? 'procurement.overview.noLoadsHint' : 'procurement.overview.noLoads',
            )}
          />
        </section>
      ) : (
        detail.loads.map((load) => (
          <LoadCard
            key={load.id}
            load={load}
            riders={ridersOf(load, bySupplier)}
            canManage={canManage}
            busy={busy}
            onRemove={() => removeLoad(load)}
            onTakeOff={(supplierId) => takeOff(load, supplierId)}
            onLines={() => setLinesOf(load)}
          />
        ))
      )}
      <section
        aria-label={t('procurement.overview.unassigned')}
        className="rounded-xl border border-dashed border-warning/60 bg-warning-soft/40 p-3"
      >
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 className="text-[0.875rem] font-semibold">{t('procurement.overview.unassigned')}</h3>
          <span className="ml-auto text-[0.8125rem] text-muted-foreground">
            {t('procurement.overview.unassignedSummary', {
              suppliers: formatCount(unassigned.length),
              boxes: formatQty(remainingBoxes.toFixed()),
            })}
          </span>
        </div>
        {unassigned.length === 0 ? (
          <p className="pt-2 text-[0.8125rem] text-muted-foreground">
            {t('procurement.overview.allAssigned')}
          </p>
        ) : (
          <ul className="mt-2 flex flex-col gap-1">
            {unassigned.map(({ supplier, remaining }) => (
              <li
                key={supplier.supplierId}
                className="flex items-center gap-2 rounded-md bg-background px-2 py-1 text-[0.8125rem]"
              >
                <span className="min-w-0 flex-1 truncate">{supplier.supplierName}</span>
                <span className="font-mono text-muted-foreground">
                  {remaining.lt(supplier.boxes)
                    ? t('procurement.overview.remainingOf', {
                        remaining: formatQty(remaining.toFixed()),
                        boxes: formatQty(supplier.boxes),
                      })
                    : formatQty(supplier.boxes)}
                </span>
                {canManage && detail.loads.length > 0 ? (
                  <NativeSelect
                    variant="filter"
                    aria-label={t('procurement.overview.assignTo', { name: supplier.supplierName })}
                    value=""
                    disabled={busy}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (value !== '') assign(supplier.supplierId, Number.parseInt(value, 10));
                    }}
                  >
                    <option value="">{t('procurement.overview.noTruck')}</option>
                    {detail.loads.map((load) => (
                      <option key={load.id} value={load.id}>
                        {loadLabel(t, load)}
                      </option>
                    ))}
                  </NativeSelect>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {canManage && detail.loads.length > 0 ? (
          <div className="mt-2 flex justify-end">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setLinesOf(detail.loads[0] ?? null)}
            >
              <Boxes aria-hidden />
              {t('procurement.overview.loadLines')}
            </Button>
          </div>
        ) : null}
      </section>
      <Dialog open={creating} onOpenChange={setCreating}>
        {creating ? (
          <TruckDialog
            truck={null}
            onClose={() => setCreating(false)}
            onCreated={(truck) => {
              setCreating(false);
              addTruck(truck.id, truck.name);
            }}
          />
        ) : null}
      </Dialog>
      <Dialog open={linesOf !== null} onOpenChange={(open) => !open && setLinesOf(null)}>
        {linesOf ? (
          <LoadLinesDialog detail={detail} initialLoad={linesOf} onClose={() => setLinesOf(null)} />
        ) : null}
      </Dialog>
    </aside>
  );
}

function LoadCard(props: {
  load: PurchaseOrderLoad;
  riders: LoadRider[];
  canManage: boolean;
  busy: boolean;
  onRemove: () => void;
  onTakeOff: (supplierId: number) => void;
  onLines: () => void;
}) {
  const { t } = useTranslation();
  const { load } = props;
  const zero = new Decimal(0);
  const boxes = props.riders.reduce((sum, rider) => sum.plus(rider.boxes), zero);
  // What this trip itself carries, from its lines (ADR-0308).
  const kg = new Decimal(load.kg);
  const capacity = load.capacityKg ? new Decimal(load.capacityKg) : null;
  const over = capacity !== null && kg.gt(capacity);
  const fill =
    capacity && !capacity.isZero()
      ? Decimal.min(kg.div(capacity).times(100).floor(), 100).toFixed()
      : null;
  const name = loadLabel(t, load);
  return (
    <section
      aria-label={name}
      className="rounded-xl bg-card p-3 shadow-card ring-1 ring-black/[0.06]"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-[0.875rem] font-semibold">{name}</span>
        {load.plate ? (
          <span className="font-mono text-[0.8125rem] text-muted-foreground">{load.plate}</span>
        ) : null}
        {!load.truckActive ? (
          <Badge variant="secondary">{t('procurement.trucks.inactive')}</Badge>
        ) : null}
        <span className="text-[0.8125rem] text-muted-foreground">
          {t('procurement.overview.loadSummary', {
            suppliers: formatCount(props.riders.length),
            boxes: formatQty(boxes.toFixed()),
            kg: formatQty(kg.toDecimalPlaces(1).toString()),
          })}
        </span>
        {props.canManage ? (
          <span className="ml-auto flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="text-link"
              disabled={props.busy}
              onClick={props.onLines}
            >
              {t('procurement.overview.loadLines')}
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label={t('procurement.overview.removeLoad', { name })}
              disabled={props.busy}
              onClick={props.onRemove}
            >
              <X aria-hidden />
            </Button>
          </span>
        ) : null}
      </div>
      {capacity ? (
        <div className="mt-2 flex items-center gap-2" aria-label={t('procurement.overview.fill')}>
          <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-fill">
            <span
              className={cn('block h-full', over ? 'bg-destructive' : 'bg-primary')}
              style={{ width: `${fill ?? '0'}%` }}
            />
          </span>
          <span
            className={cn(
              'font-mono text-[0.75rem]',
              over ? 'font-semibold text-destructive' : 'text-muted-foreground',
            )}
          >
            {t('procurement.overview.tripWeight', {
              kg: formatQty(kg.toFixed()),
              capacity: formatQty(capacity.toFixed()),
            })}
          </span>
        </div>
      ) : null}
      {over ? (
        <p className="mt-1 text-[0.75rem] font-semibold text-destructive">
          {t('procurement.overview.tripOver', {
            kg: formatQty(kg.minus(capacity ?? 0).toFixed()),
          })}
        </p>
      ) : null}
      {load.unweighted > 0 ? (
        <p className="mt-1 text-[0.75rem] text-muted-foreground">
          {t('procurement.overview.tripUnweighted', { count: load.unweighted })}
        </p>
      ) : null}
      {/* The truck's planned weight on each delivery day across all orders (ADR-0259). */}
      {load.days.map((day) => (
        <div key={day.date ?? 'none'} className="mt-1.5 flex flex-wrap items-baseline gap-x-2">
          <span className="font-mono text-[0.75rem] text-muted-foreground">
            {day.date === null
              ? t('procurement.delivery.noDay')
              : t('procurement.delivery.dayOf', { date: day.date })}
          </span>
          <TruckFigures plan={day} />
        </div>
      ))}
      {props.riders.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-1">
          {props.riders.map((rider) => (
            <li
              key={rider.supplier.supplierId}
              className="flex items-center gap-2 rounded-md bg-fill/60 px-2 py-1 text-[0.8125rem]"
            >
              <span className="min-w-0 flex-1 truncate">{rider.supplier.supplierName}</span>
              {rider.partial ? (
                <Badge variant="warning">{t('procurement.overview.partial')}</Badge>
              ) : null}
              <span className="font-mono text-muted-foreground">
                {formatQty(rider.boxes.toFixed())}
              </span>
              {props.canManage ? (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="text-muted-foreground"
                  aria-label={t('procurement.overview.takeOff', {
                    name: rider.supplier.supplierName,
                  })}
                  disabled={props.busy}
                  onClick={() => props.onTakeOff(rider.supplier.supplierId)}
                >
                  <X aria-hidden />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** The quantities typed in the dialog, per line, as text. */
type Typed = Map<number, string>;

/**
 * «Бараагаар хуваарилах» (ADR-0122): the order's lines with what each truck carries of them; the
 * manager picks the load, narrows to a supplier, the unassigned or a search, types what this load
 * takes of each line (0 takes it off) and saves. A line's quantity on this load plus what rides
 * elsewhere never exceeds the ordered quantity: the input is capped at what is left.
 */
export function LoadLinesDialog(props: {
  detail: PurchaseOrderDetail;
  initialLoad: PurchaseOrderLoad;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { detail } = props;
  const mutations = usePurchaseOrderMutations();
  const action = useAction();
  const [loadId, setLoadId] = useState(props.initialLoad.id);
  const [supplierId, setSupplierId] = useState<number | undefined>(undefined);
  const [unassigned, setUnassigned] = useState(true);
  const [urgent, setUrgent] = useState(true);
  const [q, setQ] = useState('');
  const [typed, setTyped] = useState<Typed>(new Map());
  const lines = useLoadLines(detail.id, { q, supplierId, unassigned, urgent });
  const data = useMemo(() => lines.data?.pages.flatMap((page) => page.data) ?? [], [lines.data]);
  const load = detail.loads.find((candidate) => candidate.id === loadId) ?? props.initialLoad;
  // A change of load or filter starts the typing afresh: what is typed belongs to one load.
  useEffect(() => setTyped(new Map()), [loadId, supplierId, unassigned, q, urgent]);

  const onThis = (line: LoadLine) =>
    line.loads.find((entry) => entry.loadId === loadId)?.qty ?? '0';
  const elsewhere = (line: LoadLine) =>
    line.loads
      .filter((entry) => entry.loadId !== loadId)
      .reduce((sum, entry) => sum.plus(entry.qty), new Decimal(0));
  const cap = (line: LoadLine) => new Decimal(line.qty).minus(elsewhere(line));
  const valueOf = (line: LoadLine) => typed.get(line.lineId) ?? onThis(line);
  const parse = (text: string): Decimal | null => {
    const clean = text.replace(/\s/g, '').replace(',', '.');
    return /^\d{1,11}(\.\d{1,3})?$/.test(clean) ? new Decimal(clean) : null;
  };
  const changes = data.flatMap((line) => {
    const text = typed.get(line.lineId);
    if (text === undefined) return [];
    const qty = parse(text.trim() === '' ? '0' : text);
    if (qty === null || qty.equals(onThis(line))) return [];
    return [{ supplierId: line.supplierId, productId: line.productId, qty: qty.toFixed() }];
  });
  const invalid = data.some((line) => {
    const text = typed.get(line.lineId);
    if (text === undefined) return false;
    const qty = parse(text.trim() === '' ? '0' : text);
    return qty === null || qty.gt(cap(line));
  });
  const fillAll = () => {
    const next = new Map(typed);
    for (const line of data) next.set(line.lineId, cap(line).toFixed());
    setTyped(next);
  };
  // The trip's weight as typed (ADR-0308): what it carries saved, plus the typed differences.
  const capacity = load.capacityKg ? new Decimal(load.capacityKg) : null;
  const weightOf = (line: LoadLine, qty: Decimal) =>
    line.unitWeightKg === null ? new Decimal(0) : qty.times(line.unitWeightKg);
  const typedKg = data.reduce((sum, line) => {
    const text = typed.get(line.lineId);
    if (text === undefined) return sum;
    const qty = parse(text.trim() === '' ? '0' : text);
    if (qty === null) return sum;
    return sum.plus(weightOf(line, qty.minus(onThis(line))));
  }, new Decimal(0));
  const tripKg = Decimal.max(new Decimal(load.kg).plus(typedKg), 0);
  /**
   * «Яаралтайг санал болгох» (ADR-0308): the most urgent lines first («Дууссан», then «Дуусаж буй»
   * by days left), each with what is left of it, until the truck's capacity is reached; a line
   * that does not fit whole takes the boxes that do.
   */
  const suggestUrgent = () => {
    const next = new Map(typed);
    let left = capacity === null ? null : capacity.minus(tripKg);
    for (const line of data) {
      if (line.urgency === null || line.urgency.status === 'OK') continue;
      if (left !== null && left.lte(0)) break;
      const current = parse(valueOf(line).trim() === '' ? '0' : valueOf(line)) ?? new Decimal(0);
      let add = Decimal.max(cap(line).minus(current), 0);
      if (add.isZero()) continue;
      if (left !== null && line.unitWeightKg !== null && !new Decimal(line.unitWeightKg).isZero()) {
        add = Decimal.min(add, left.div(line.unitWeightKg).floor());
        left = left.minus(weightOf(line, add));
      }
      if (add.isZero()) continue;
      next.set(line.lineId, current.plus(add).toFixed());
    }
    setTyped(next);
  };
  const save = () =>
    void action.run(async () => {
      await mutations.setLoadLines.mutateAsync({ id: detail.id, loadId, lines: changes });
      toast.success(t('procurement.overview.loadSaved', { truck: loadLabel(t, load) }));
      setTyped(new Map());
      await lines.refetch();
    });

  return (
    <DialogContent size="xl" closeLabel={t('common.close')}>
      <DialogHeader>
        <DialogTitle>
          {t('procurement.overview.loadLinesTitle', { truck: loadLabel(t, load) })}
        </DialogTitle>
      </DialogHeader>
      <p className="text-[0.8125rem] text-muted-foreground">
        {t('procurement.overview.loadLinesHint')}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect
          aria-label={t('procurement.overview.loads')}
          value={String(loadId)}
          onChange={(event) => setLoadId(Number.parseInt(event.target.value, 10))}
        >
          {detail.loads.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {loadLabel(t, candidate)}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          variant="filter"
          aria-label={t('procurement.history.supplier')}
          value={supplierId === undefined ? '' : String(supplierId)}
          onChange={(event) =>
            setSupplierId(
              event.target.value === '' ? undefined : Number.parseInt(event.target.value, 10),
            )
          }
        >
          <option value="">{t('procurement.overview.allSuppliers')}</option>
          {detail.suppliers
            .filter((supplier) => supplier.lineCount > 0)
            .map((supplier) => (
              <option key={supplier.supplierId} value={supplier.supplierId}>
                {supplier.supplierName}
              </option>
            ))}
        </NativeSelect>
        <FilterToggle
          label={t('procurement.overview.unassignedOnly')}
          checked={unassigned}
          onCheckedChange={setUnassigned}
        />
        <FilterToggle
          label={t('procurement.overview.urgentFirst')}
          checked={urgent}
          onCheckedChange={setUrgent}
        />
        <SearchField
          className="min-w-[14rem] flex-1"
          placeholder={t('procurement.overview.searchLines')}
          value={q}
          onChange={(event) => setQ(event.target.value)}
        />
        <Button
          variant="outline"
          size="sm"
          onClick={suggestUrgent}
          disabled={!data.some((line) => line.urgency !== null && line.urgency.status !== 'OK')}
        >
          <Flame aria-hidden />
          {t('procurement.overview.suggestUrgent')}
        </Button>
        <Button variant="outline" size="sm" onClick={fillAll} disabled={data.length === 0}>
          {t('procurement.overview.fillRemaining')}
        </Button>
      </div>
      <div
        className={cn(
          'flex flex-wrap items-baseline gap-x-3 rounded-lg px-3 py-2 text-[0.8125rem]',
          capacity !== null && tripKg.gt(capacity)
            ? 'bg-destructive/10 text-destructive'
            : 'bg-fill/60',
        )}
        aria-live="polite"
      >
        <span className="font-semibold">
          {capacity === null
            ? t('procurement.overview.tripKgOnly', { kg: formatQty(tripKg.toFixed(1)) })
            : t('procurement.overview.tripWeight', {
                kg: formatQty(tripKg.toFixed(1)),
                capacity: formatQty(capacity.toFixed()),
              })}
        </span>
        {capacity !== null ? (
          <span>
            {tripKg.gt(capacity)
              ? t('procurement.overview.tripOver', {
                  kg: formatQty(tripKg.minus(capacity).toFixed(1)),
                })
              : t('procurement.overview.tripLeft', {
                  kg: formatQty(capacity.minus(tripKg).toFixed(1)),
                })}
          </span>
        ) : null}
      </div>
      <ProblemAlert problem={action.problem ?? problemFromError(lines.error)} />
      <div className="max-h-[55vh] overflow-auto rounded-lg border border-border/80">
        {lines.isPending ? (
          <p className="px-3 py-2 text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : data.length === 0 ? (
          <EmptyState title={t('procurement.overview.noLines')} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('procurement.overview.columnUrgency')}</TableHead>
                <TableHead>{t('procurement.overview.columnSupplier')}</TableHead>
                <TableHead>{t('procurement.detail.columns.sku')}</TableHead>
                <TableHead>{t('procurement.detail.columns.name')}</TableHead>
                <TableHead className="text-right">{t('procurement.overview.ordered')}</TableHead>
                <TableHead className="text-right">
                  {t('procurement.overview.columnElsewhere')}
                </TableHead>
                <TableHead className="text-right">
                  {t('procurement.overview.columnRemaining')}
                </TableHead>
                <TableHead className="w-[7rem] text-right">
                  {t('procurement.overview.columnOnThis')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.map((line) => {
                const other = elsewhere(line);
                const limit = cap(line);
                const value = valueOf(line);
                const qty = parse(value.trim() === '' ? '0' : value);
                const over = qty === null || qty.gt(limit);
                const remaining = qty === null ? limit : Decimal.max(limit.minus(qty), 0);
                return (
                  <TableRow key={line.lineId}>
                    <TableCell>
                      <UrgencyBadge urgency={line.urgency} />
                    </TableCell>
                    <TableCell className="max-w-[12rem] truncate">{line.supplierName}</TableCell>
                    <TableCell className="font-mono">{line.sku}</TableCell>
                    <TableCell className="max-w-[18rem] truncate">{line.productName}</TableCell>
                    <TableCell className="text-right font-mono">
                      {formatQty(line.qty)} {line.unitName}
                    </TableCell>
                    <TableCell className="text-right font-mono text-muted-foreground">
                      {other.isZero() ? '' : formatQty(other.toFixed())}
                    </TableCell>
                    <TableCell
                      className={cn(
                        'text-right font-mono',
                        remaining.isZero() ? 'text-success' : 'text-warning',
                      )}
                    >
                      {formatQty(remaining.toFixed())}
                    </TableCell>
                    <TableCell className="text-right">
                      <Input
                        inputMode="decimal"
                        className={cn(
                          'h-8 w-24 text-right font-mono',
                          over && 'border-destructive',
                        )}
                        aria-label={t('procurement.overview.onThisNamed', {
                          name: line.productName,
                        })}
                        aria-invalid={over}
                        value={value}
                        onChange={(event) =>
                          setTyped((current) =>
                            new Map(current).set(line.lineId, event.target.value),
                          )
                        }
                      />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        <LoadMore query={lines} />
      </div>
      <DialogFooter>
        <span className="mr-auto text-[0.8125rem] text-muted-foreground">
          {t('procurement.overview.changedLines', { count: changes.length })}
        </span>
        <Button variant="outline" onClick={props.onClose}>
          {t('common.close')}
        </Button>
        <Button
          onClick={save}
          disabled={changes.length === 0 || invalid}
          pending={mutations.setLoadLines.isPending}
        >
          {t('procurement.overview.saveLoad')}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

/**
 * How urgently the shelves need a product now (ADR-0308): «Дууссан», «N хоног» (дуусаж буй), or
 * nothing when it is fine.
 */
function UrgencyBadge({ urgency }: { urgency: StockUrgency | null }) {
  const { t } = useTranslation();
  if (urgency === null || urgency.status === 'OK') return null;
  if (urgency.status === 'OUT') {
    return <Badge variant="destructive">{t('procurement.overview.urgencyOut')}</Badge>;
  }
  return (
    <Badge variant="warning">
      {urgency.daysLeft === null
        ? t('procurement.overview.urgencyLow')
        : t('procurement.overview.urgencyDays', { days: formatQty(urgency.daysLeft) })}
    </Badge>
  );
}
