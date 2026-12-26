import type {
  CardStockState,
  OrderStatus,
  PaymentMethod,
  PickStatus,
  PipelineKind,
} from '@tugeel/shared/sales';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { ordererOf } from './orderer';

const PICK_VARIANTS = {
  OPEN: 'outline',
  PICKING: 'warning',
  DONE: 'success',
} as const satisfies Record<PickStatus, string>;

/** A part's status as a badge in its tone: not started, being picked (by whom), picked (by whom). */
export function PickStatusBadge({
  part,
}: {
  part: { status: PickStatus; pickerName: string | null };
}) {
  const { t } = useTranslation();
  return (
    <Badge variant={PICK_VARIANTS[part.status]}>
      {part.status === 'OPEN'
        ? t('sales.pick.status.OPEN')
        : t(`sales.pick.status.${part.status}`, { name: part.pickerName ?? '' })}
    </Badge>
  );
}

/**
 * docs/ui.md status colours: a draft grey, the order on its way blue, a pending approval orange
 * (it waits for someone), a failed delivery red, done green, cancelled an outline.
 */
const STATUS_VARIANTS = {
  DRAFT: 'secondary',
  SUBMITTED: 'default',
  APPROVAL_PENDING: 'warning',
  CONFIRMED: 'default',
  PICKING: 'default',
  PACKED: 'default',
  DISPATCHED: 'default',
  DELIVERED: 'success',
  DELIVERY_FAILED: 'destructive',
  INVOICED: 'success',
  CLOSED: 'success',
  CANCELLED: 'outline',
} as const satisfies Record<OrderStatus, string>;

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  const { t } = useTranslation();
  return <Badge variant={STATUS_VARIANTS[status]}>{t(`sales.statuses.${status}`)}</Badge>;
}

const PAYMENT_VARIANTS = {
  CREDIT: 'warning',
  CASH: 'success',
  BANK_TRANSFER: 'default',
} as const satisfies Record<PaymentMethod, string>;

/**
 * The order's label (ADR-0058): how it is paid, «Зээл» in orange and «Бэлнээр» in green, square so
 * it never reads as the round status pill beside it.
 */
export function PaymentLabel({ method }: { method: PaymentMethod }) {
  const { t } = useTranslation();
  return (
    <Badge variant={PAYMENT_VARIANTS[method]} className="rounded-md">
      {t(`sales.paymentMethods.${method}`)}
    </Badge>
  );
}

const STOCK_VARIANTS = {
  NONE: 'outline',
  RESERVED: 'warning',
  PICKED: 'default',
  SOLD: 'success',
  EMPTY: 'destructive',
} as const satisfies Record<CardStockState, string>;

/**
 * What the order holds of the stock (owner 2026-12-08): reserved, picked goods waiting, sold, or
 * nothing — so a card on «Устгах» shows at once whether it still holds stock.
 */
export function StockLabel({ stock }: { stock: CardStockState }) {
  const { t } = useTranslation();
  return (
    <Badge
      variant={STOCK_VARIANTS[stock]}
      className="rounded-md"
      title={t(`sales.stock.hint.${stock}`)}
    >
      {t(`sales.stock.label.${stock}`)}
    </Badge>
  );
}

/**
 * Whose order a short row is: the customer with who entered it after them; on a transfer board the
 * employee alone (`ordererOf`).
 */
export function OrdererNames({
  order,
  kind,
}: {
  order: { customerName: string; createdByName: string | null };
  kind: PipelineKind;
}) {
  return (
    <>
      <span className="font-medium">{ordererOf(order, kind)}</span>
      {kind === 'SALES' && order.createdByName ? (
        <span className="text-muted-foreground">{` · ${order.createdByName}`}</span>
      ) : null}
    </>
  );
}
