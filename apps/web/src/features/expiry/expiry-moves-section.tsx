import { Store } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { FormField } from '@/components/form';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { PanelSection } from '@/components/record-sheet';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatUbMinute } from '@/lib/dayjs';
import { formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import type { ExpiryItem } from './api';
import { type ExpiryMove, useExpiryMove, useExpiryPlaces } from './commerce-api';

const STATE_VARIANT = {
  WAITING: 'warning',
  MOVED: 'success',
  CANCELLED: 'secondary',
} as const;

/**
 * Where the record's units are, and the warehouse-to-hall moves (ADR-0358 #3). A move places an
 * order on the hall's move board; the hall's count grows only once that order is delivered, so the
 * state shown here always comes from the order itself.
 */
export function ExpiryMovesSection({ item }: { item: ExpiryItem }) {
  const { t } = useTranslation();
  const places = useExpiryPlaces(item.id);
  const canMove = useHasPermission('expiry.items.manage');
  const archived = item.status === 'ARCHIVED';
  const unit = item.product.baseUomName;
  const view = places.data;
  return (
    <PanelSection title={t('expiry.moves.title')}>
      <ProblemAlert problem={problemFromError(places.error)} onRetry={places.refetch} />
      {places.isPending ? <p>{t('common.loading')}</p> : null}
      {view ? (
        <div className="flex flex-col gap-3">
          {view.hallEmpty ? (
            <Alert role="status">
              <Store aria-hidden />
              <AlertTitle>{t('expiry.moves.hallEmpty.title')}</AlertTitle>
              <AlertDescription>
                {t('expiry.moves.hallEmpty.description', {
                  qty: formatQty(view.movable),
                  unit,
                })}
              </AlertDescription>
            </Alert>
          ) : null}
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm @[36rem]:grid-cols-4">
            <PlaceFact label={t('expiry.moves.warehouseLeft')} value={view.warehouseLeft} />
            <PlaceFact label={t('expiry.moves.hallLeft')} value={view.hallLeft} />
            <PlaceFact label={t('expiry.moves.moved')} value={view.moved} />
            <PlaceFact label={t('expiry.moves.waiting')} value={view.waiting} />
          </dl>
          {canMove && !archived ? (
            <MoveForm itemId={item.id} unit={unit} movable={view.movable} halls={view.halls} />
          ) : null}
          {view.moves.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('expiry.moves.empty')}</p>
          ) : (
            <ul className="space-y-2">
              {view.moves.map((move) => (
                <MoveRow key={move.id} move={move} unit={unit} />
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </PanelSection>
  );
}

function PlaceFact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono font-bold">{formatQty(value)}</dd>
    </div>
  );
}

function MoveForm(props: {
  itemId: number;
  unit: string;
  movable: string;
  halls: { warehouseId: number; name: string }[];
}) {
  const { t } = useTranslation();
  const move = useExpiryMove(props.itemId);
  const action = useAction();
  const key = useRef(randomUuid());
  const [qty, setQty] = useState('');
  const [hall, setHall] = useState('');
  const many = props.halls.length > 1;
  const movable = Number(props.movable);
  const typed = Number(qty);
  const valid = /^\d+$/.test(qty) && typed > 0 && typed <= movable && (!many || hall !== '');
  if (movable <= 0 && !action.problem) {
    return <p className="text-sm text-muted-foreground">{t('expiry.moves.nothingToMove')}</p>;
  }
  const submit = async () => {
    if (!valid || move.isPending) return;
    const ok = await action.run(() =>
      move.mutateAsync({
        key: key.current,
        body: { qty, ...(many ? { hallWarehouseId: Number(hall) } : {}) },
      }),
    );
    if (ok) {
      key.current = randomUuid();
      setQty('');
      setHall('');
      toast.success(t('expiry.moves.placed'));
    }
  };
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <FormField
        label={t('expiry.moves.qty', { unit: props.unit })}
        htmlFor="expiry-move-qty"
        hint={t('expiry.moves.qtyHint', { qty: formatQty(props.movable), unit: props.unit })}
      >
        <Input
          id="expiry-move-qty"
          inputMode="numeric"
          className="w-32"
          value={qty}
          onChange={(e) => {
            action.clear();
            setQty(e.target.value.trim());
          }}
        />
      </FormField>
      {many ? (
        <FormField label={t('expiry.moves.hall')} htmlFor="expiry-move-hall">
          <NativeSelect
            id="expiry-move-hall"
            value={hall}
            onChange={(e) => {
              action.clear();
              setHall(e.target.value);
            }}
          >
            <option value="">{t('expiry.moves.pickHall')}</option>
            {props.halls.map((row) => (
              <option key={row.warehouseId} value={row.warehouseId}>
                {row.name}
              </option>
            ))}
          </NativeSelect>
        </FormField>
      ) : null}
      <Button type="submit" disabled={!valid || move.isPending}>
        {t('expiry.moves.submit')}
      </Button>
      <div className="basis-full">
        <ProblemAlert problem={action.problem} />
      </div>
    </form>
  );
}

function MoveRow({ move, unit }: { move: ExpiryMove; unit: string }) {
  const { t } = useTranslation();
  return (
    <li className="rounded-lg border p-3 text-sm">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <Badge variant={STATE_VARIANT[move.state]}>{t(`expiry.moves.states.${move.state}`)}</Badge>
        <time dateTime={move.createdAt}>{formatUbMinute(move.createdAt)}</time>
      </div>
      <p>
        {t('expiry.moves.line', {
          qty: formatQty(move.qty),
          unit,
          hall: move.hallName,
          name: move.createdByName,
        })}
        {move.state === 'MOVED' && move.movedQty !== null && move.movedQty !== move.qty
          ? ` ${t('expiry.moves.movedPart', { qty: formatQty(move.movedQty), unit })}`
          : null}
      </p>
      <p className="mt-1 flex flex-wrap gap-x-3">
        <Link
          to={`/sales/orders/${move.orderId}`}
          className="text-link underline-offset-4 hover:underline"
        >
          {t('expiry.moves.order', { number: move.orderNumber ?? `#${move.orderId}` })}
        </Link>
        {move.transfers.map((transfer) => (
          <Link
            key={transfer.id}
            to={`/inventory/transfers/${transfer.id}`}
            className="text-link underline-offset-4 hover:underline"
          >
            {t('expiry.moves.transfer', { number: transfer.number })}
          </Link>
        ))}
      </p>
    </li>
  );
}
