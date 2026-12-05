import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { EdgeQpayInvoice } from '@tugeel/shared/pos';
import dayjs from 'dayjs';
import { CircleCheck, LoaderCircle, RefreshCw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { BUSINESS_TZ } from '@/lib/dayjs';
import { formatTugrik } from '@/lib/money';
import { edgeProblemOf } from '../edge-client';
import { useKiosk } from '../kiosk-context';
import { useProblemText } from '../messages';
import { KioskAlert } from './layout';
import { QrCode } from './qr-code';

/** What the panel is asked to take: a QPay type's row of the payment, for its amount. */
export interface QpayRequest {
  rowKey: number;
  paymentTypeId: number;
  /** The wire amount (two decimals). */
  amount: string;
  /** The invoice already drawn for this row and amount, shown again instead of a new one. */
  clientId: string;
}

/** How often the kiosk asks its edge (never QPay itself) whether the invoice is paid. */
const POLL_MS = 2_000;

const qpayKey = (clientId: string) => ['kiosk', 'qpay', clientId] as const;

/**
 * ADR-0290: the QR of a QPay invoice for one payment row. The centre makes the invoice; the kiosk
 * asks the edge every 2 s for what the centre holds, «Шалгах» asks QPay once, «Цуцлах» cancels an
 * unpaid one. PAID (from QPay's payment check only) hands the invoice to the payment and closes.
 */
export function QpayDialog(props: {
  request: QpayRequest | null;
  onPaid: (rowKey: number, invoice: EdgeQpayInvoice) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={props.request !== null}>
      <DialogContent
        size="sm"
        guard={false}
        showCloseButton={false}
        onEscapeKeyDown={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{t('posKiosk.pay.qpay.title')}</DialogTitle>
          <DialogDescription>{t('posKiosk.pay.qpay.description')}</DialogDescription>
        </DialogHeader>
        {props.request ? (
          <QpayPanel
            key={props.request.clientId}
            request={props.request}
            onPaid={props.onPaid}
            onClose={props.onClose}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function QpayPanel(props: {
  request: QpayRequest;
  onPaid: (rowKey: number, invoice: EdgeQpayInvoice) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { client } = useKiosk();
  const queryClient = useQueryClient();
  const problemText = useProblemText();
  const { request } = props;
  const key = qpayKey(request.clientId);
  const [created, setCreated] = useState(false);
  const [checkedOnce, setCheckedOnce] = useState(false);

  const keep = (invoice: EdgeQpayInvoice) => queryClient.setQueryData(key, invoice);
  const create = useMutation({
    mutationFn: () =>
      client.createQpayInvoice({
        clientId: request.clientId,
        paymentTypeId: request.paymentTypeId,
        amount: request.amount,
      }),
    onSuccess: (invoice) => {
      keep(invoice);
      setCreated(true);
    },
  });
  // The invoice is asked for once when the panel opens; a repeat answers the same one.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    create.mutate();
  }, [create]);

  const status = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => client.qpayInvoice(request.clientId, signal),
    enabled: created,
    refetchInterval: (query) => (query.state.data?.status === 'PENDING' ? POLL_MS : false),
    retry: false,
    staleTime: 0,
  });
  const invoice = status.data ?? null;

  const check = useMutation({
    mutationFn: () => client.checkQpayInvoice(request.clientId),
    onSuccess: (answer) => {
      keep(answer);
      setCheckedOnce(true);
    },
  });
  const cancel = useMutation({
    mutationFn: () => client.cancelQpayInvoice(request.clientId),
    onSuccess: (answer) => {
      keep(answer);
      if (answer.status !== 'PAID') props.onClose();
    },
    onError: (error) => {
      // Paid while the cashier was cancelling: the panel takes the payment instead.
      if (edgeProblemOf(error).code === 'POS_QPAY_ALREADY_PAID') void status.refetch();
    },
  });

  // Paid: the payment takes it once and the panel closes.
  const handed = useRef(false);
  const { onPaid } = props;
  useEffect(() => {
    if (invoice?.status !== 'PAID' || handed.current) return;
    handed.current = true;
    onPaid(request.rowKey, invoice);
  }, [invoice, onPaid, request.rowKey]);

  const pending = invoice?.status === 'PENDING';
  const closable =
    create.isError ||
    invoice?.status === 'CANCELLED' ||
    invoice?.status === 'FAILED' ||
    (cancel.isError && edgeProblemOf(cancel.error).code !== 'POS_QPAY_ALREADY_PAID');

  return (
    <div className="grid min-w-0 gap-4">
      <p className="flex items-baseline justify-between gap-3 rounded-xl bg-canvas px-4 py-2">
        <span className="text-[0.9375rem] font-medium">{t('posKiosk.pay.qpay.amount')}</span>
        <span className="font-mono text-2xl font-semibold">{formatTugrik(request.amount)}</span>
      </p>

      {/* Only a PENDING invoice can still be paid: a FAILED or CANCELLED one shows no QR. */}
      {invoice?.qrText && invoice.status === 'PENDING' ? (
        <div className="space-y-2">
          <QrCode
            data={invoice.qrText}
            label={t('posKiosk.pay.qpay.qrLabel')}
            className="size-56"
          />
          {invoice.shortUrl ? (
            <p className="truncate text-center font-mono text-sm text-muted-foreground">
              {t('posKiosk.pay.qpay.shortUrl', { url: invoice.shortUrl })}
            </p>
          ) : null}
        </div>
      ) : null}

      <p role="status" className="flex items-center justify-center gap-2 text-[0.9375rem]">
        {create.isPending ||
        (!invoice && !create.isError) ||
        (invoice?.status === 'PENDING' && !invoice.qrText) ? (
          <>
            <LoaderCircle aria-hidden className="size-5 animate-spin" />
            {t('posKiosk.pay.qpay.creating')}
          </>
        ) : invoice?.status === 'PENDING' ? (
          <>
            <LoaderCircle aria-hidden className="size-5 animate-spin text-primary" />
            {t('posKiosk.pay.qpay.waiting')}
          </>
        ) : invoice?.status === 'PAID' ? (
          <span className="flex items-center gap-2 font-semibold text-success">
            <CircleCheck aria-hidden className="size-5" />
            {t('posKiosk.pay.qpay.paid')}
          </span>
        ) : invoice?.status === 'CANCELLED' ? (
          t('posKiosk.pay.qpay.cancelled')
        ) : invoice?.status === 'FAILED' ? (
          t('posKiosk.pay.qpay.failed')
        ) : null}
      </p>

      {create.isError ? <KioskAlert>{problemText(create.error)}</KioskAlert> : null}
      {check.isError ? <KioskAlert>{problemText(check.error)}</KioskAlert> : null}
      {cancel.isError ? <KioskAlert>{problemText(cancel.error)}</KioskAlert> : null}
      {pending && checkedOnce && !check.isPending && !check.isError ? (
        <p className="rounded-xl bg-warning-soft px-4 py-2 text-sm text-warning">
          {t('posKiosk.pay.qpay.notYet')}
        </p>
      ) : null}

      <DialogFooter>
        {create.isError ? (
          <Button
            type="button"
            variant="outline"
            className="h-11"
            disabled={create.isPending}
            onClick={() => create.mutate()}
          >
            <RefreshCw />
            {t('posKiosk.pay.qpay.retry')}
          </Button>
        ) : null}
        {pending ? (
          <>
            <Button
              type="button"
              variant="ghost"
              className="h-11"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate()}
            >
              <X />
              {cancel.isPending ? t('posKiosk.pay.qpay.cancelling') : t('posKiosk.pay.qpay.cancel')}
            </Button>
            <Button
              type="button"
              className="h-11 px-6"
              disabled={check.isPending || cancel.isPending}
              onClick={() => check.mutate()}
            >
              <RefreshCw />
              {check.isPending ? t('posKiosk.pay.qpay.checking') : t('posKiosk.pay.qpay.check')}
            </Button>
          </>
        ) : null}
        {closable ? (
          <Button type="button" variant="ghost" className="h-11" onClick={props.onClose}>
            {t('posKiosk.pay.qpay.close')}
          </Button>
        ) : null}
      </DialogFooter>
    </div>
  );
}

const timeOf = (iso: string) => dayjs(iso).tz(BUSINESS_TZ).format('HH:mm');

/**
 * ADR-0290: the till's QPay invoices that QPay confirmed paid and no sale has used (a payment
 * closed after the customer paid, or paid after the cashier cancelled): each can pay this sale.
 */
export function QpayUnusedPanel(props: {
  invoices: readonly EdgeQpayInvoice[];
  busy: boolean;
  onUse: (invoice: EdgeQpayInvoice) => void;
}) {
  const { t } = useTranslation();
  if (props.invoices.length === 0) return null;
  return (
    <section
      aria-labelledby="pay-qpay-unused-title"
      className="space-y-2 rounded-xl bg-info-soft p-3"
    >
      <h3 id="pay-qpay-unused-title" className="text-[0.9375rem] font-semibold">
        {t('posKiosk.pay.qpay.unused.title')}
      </h3>
      <ul className="space-y-2">
        {props.invoices.map((invoice) => (
          <li key={invoice.clientId} className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 font-mono text-sm">
              {t('posKiosk.pay.qpay.unused.text', {
                amount: formatTugrik(invoice.amount),
                time: timeOf(invoice.paidAt ?? invoice.createdAt),
              })}
            </span>
            <Button
              type="button"
              variant="secondary"
              className="h-11"
              disabled={props.busy}
              onClick={() => props.onUse(invoice)}
            >
              {t('posKiosk.pay.qpay.unused.use')}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
