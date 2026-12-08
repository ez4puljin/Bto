import { CalendarClock } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { DateInput, TimeInput } from '@/components/date-input';
import { DialogFormFooter, FormField } from '@/components/form';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatUbMinute, ubInstant } from '@/lib/dayjs';
import { formatQty } from '@/lib/money';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import {
  type PurchaseOrderSupplier,
  type TruckDayPlan,
  usePurchaseOrder,
  usePurchaseOrderMutations,
  useSupplierTruckPlan,
} from './api';
import { loadLabel } from './order-format';

/** «Хоцорсон» (ADR-0259): the expected delivery passed before «Ирсэн». */
export function LateBadge({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <Badge variant="destructive" className={className}>
      {t('procurement.delivery.late')}
    </Badge>
  );
}

/**
 * A supplier's «Хүргэх огноо, цаг» on the order page (ADR-0259): the time with «Хоцорсон» when it
 * passed, and for who types the supplier's quantities a button that opens the dialog.
 */
export function DeliveryChip(props: { orderId: number; supplier: PurchaseOrderSupplier }) {
  const { t } = useTranslation();
  const { supplier } = props;
  const [open, setOpen] = useState(false);
  const at = supplier.expectedDeliveryAt;
  if (at === null && !supplier.canSetDelivery) return null;
  const text =
    at === null
      ? t('procurement.delivery.set')
      : t('procurement.delivery.at', { time: formatUbMinute(at) });
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {supplier.canSetDelivery ? (
        <button
          type="button"
          title={at === null ? undefined : t('procurement.delivery.change')}
          className={cn(
            'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.6875rem] hover:bg-slate-200 touch:min-h-11',
            at === null ? 'text-indigo-600' : 'bg-slate-100 text-slate-700',
          )}
          onClick={() => setOpen(true)}
        >
          <CalendarClock aria-hidden className="size-3" />
          {text}
        </button>
      ) : (
        <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[0.6875rem] text-slate-700">
          <CalendarClock aria-hidden className="size-3" />
          {text}
        </span>
      )}
      {supplier.late ? <LateBadge /> : null}
      <Dialog open={open} onOpenChange={setOpen}>
        {open ? (
          <DeliveryDialog
            orderId={props.orderId}
            supplier={supplier}
            onClose={() => setOpen(false)}
          />
        ) : null}
      </Dialog>
    </span>
  );
}

function DeliveryDialog(props: {
  orderId: number;
  supplier: PurchaseOrderSupplier;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mutations = usePurchaseOrderMutations();
  const action = useAction();
  const canManage = useHasPermission('procurement.orders.manage');
  const order = usePurchaseOrder(props.orderId);
  const { supplier } = props;
  const current = supplier.expectedDeliveryAt;
  const shown = current === null ? null : formatUbMinute(current);
  const [date, setDate] = useState(shown?.slice(0, 10) ?? '');
  const [time, setTime] = useState(shown?.slice(11, 16) ?? '');
  const [missing, setMissing] = useState(false);
  // The truck it rides on now: the one load holding its lines; several: none chosen.
  // Only the trucks named on this order («Машины ачилт», ADR-0308), each trip on its own.
  const loads = order.data?.loads ?? [];
  const ridden = loads.filter((load) => supplier.loadIds.includes(load.id));
  const [loadId, setLoadId] = useState<number | undefined>(
    ridden.length === 1 ? ridden[0]?.id : undefined,
  );
  const chosen = loads.find((load) => load.id === loadId);
  const plan = useSupplierTruckPlan(
    props.orderId,
    supplier.supplierId,
    canManage ? chosen?.truckId : undefined,
    date === '' ? undefined : date,
    chosen?.id,
  );
  const pending = mutations.setDelivery.isPending || mutations.placeSupplier.isPending;
  const save = (expectedAt: string | null) =>
    void action.run(async () => {
      if (expectedAt !== current) {
        await mutations.setDelivery.mutateAsync({
          id: props.orderId,
          supplierId: supplier.supplierId,
          expectedAt,
        });
      }
      if (canManage && chosen !== undefined && expectedAt !== null) {
        await mutations.placeSupplier.mutateAsync({
          id: props.orderId,
          supplierId: supplier.supplierId,
          truckId: chosen.truckId,
          loadId: chosen.id,
        });
        toast.success(t('procurement.delivery.truckPlaced', { truck: loadLabel(t, chosen) }));
      } else {
        toast.success(
          t(expectedAt === null ? 'procurement.delivery.cleared' : 'procurement.delivery.saved'),
        );
      }
      props.onClose();
    });
  return (
    <DialogContent size="md" closeLabel={t('common.close')}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (pending) return;
          if (date === '' || time === '') {
            setMissing(true);
            return;
          }
          save(ubInstant(date, time));
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t('procurement.delivery.title', { name: supplier.supplierName })}
          </DialogTitle>
          <DialogDescription>{t('procurement.delivery.hint')}</DialogDescription>
        </DialogHeader>
        <ProblemAlert problem={action.problem} />
        <div className="grid grid-cols-2 gap-3">
          <FormField label={t('procurement.delivery.date')} htmlFor="po-delivery-date">
            <DateInput id="po-delivery-date" value={date} onChange={setDate} />
          </FormField>
          <FormField label={t('procurement.delivery.time')} htmlFor="po-delivery-time">
            <TimeInput id="po-delivery-time" value={time} onChange={setTime} />
          </FormField>
        </div>
        {missing && (date === '' || time === '') ? (
          <p className="text-sm text-destructive">{t('procurement.delivery.required')}</p>
        ) : null}
        {canManage ? (
          <div className="space-y-2">
            <FormField label={t('procurement.delivery.truck')} htmlFor="po-delivery-truck">
              <NativeSelect
                id="po-delivery-truck"
                value={loadId === undefined ? '' : String(loadId)}
                onChange={(event) => {
                  const id = Number.parseInt(event.target.value, 10);
                  setLoadId(Number.isSafeInteger(id) ? id : undefined);
                }}
              >
                <option value="">{t('procurement.delivery.noTruck')}</option>
                {loads.map((load) => (
                  <option key={load.id} value={load.id}>
                    {load.plate ? `${loadLabel(t, load)} · ${load.plate}` : loadLabel(t, load)}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            {loads.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t('procurement.delivery.noLoadsOnOrder')}
              </p>
            ) : null}
            {ridden.length > 1 ? (
              <p className="text-xs text-muted-foreground">
                {t('procurement.delivery.severalTrucks')}
              </p>
            ) : null}
            {plan.data && chosen !== undefined ? (
              <TruckFigures plan={plan.data} supplierKg={plan.data.supplierKg} />
            ) : null}
            <p className="text-xs text-muted-foreground">{t('procurement.delivery.truckHint')}</p>
          </div>
        ) : null}
        <DialogFormFooter
          pending={pending}
          onCancel={props.onClose}
          start={
            current === null ? undefined : (
              <Button type="button" variant="ghost" disabled={pending} onClick={() => save(null)}>
                {t('procurement.delivery.clear')}
              </Button>
            )
          }
        />
      </form>
    </DialogContent>
  );
}

/**
 * A truck's day (ADR-0259): «Даац», «Төлөвлөгдсөн», «Энэ нийлүүлэгч» (in the picker), «Үлдэх»; red
 * with «Даац хэтэрсэн» when over; «Жингүй бараа: N» when some products have no weight.
 */
export function TruckFigures({ plan, supplierKg }: { plan: TruckDayPlan; supplierKg?: string }) {
  const { t } = useTranslation();
  const kg = (value: string) => formatQty(value);
  return (
    <p
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem]',
        plan.over ? 'text-destructive' : 'text-muted-foreground',
      )}
    >
      <span>
        {plan.capacityKg === null
          ? t('procurement.delivery.noCapacity')
          : t('procurement.delivery.capacity', { kg: kg(plan.capacityKg) })}
      </span>
      <span>{t('procurement.delivery.planned', { kg: kg(plan.plannedKg) })}</span>
      {supplierKg === undefined ? null : (
        <span>{t('procurement.delivery.supplierKg', { kg: kg(supplierKg) })}</span>
      )}
      {plan.leftKg === null ? null : (
        <span className="font-medium">
          {t('procurement.delivery.left', { kg: kg(plan.leftKg) })}
        </span>
      )}
      {plan.over ? <Badge variant="destructive">{t('procurement.delivery.over')}</Badge> : null}
      {plan.unweighted > 0 ? (
        <Badge variant="warning">
          {t('procurement.delivery.unweighted', { count: plan.unweighted })}
        </Badge>
      ) : null}
    </p>
  );
}
