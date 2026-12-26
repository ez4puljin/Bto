import type { ProblemDetails } from '@tugeel/api-client';
import { Decimal } from '@tugeel/shared/money';
import { Printer, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { FormField } from '@/components/form';
import { PrintFormatToggle } from '@/components/print-format-toggle';
import { ProblemText } from '@/components/problem-alert';
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { SaleEbarimt } from '@/features/finance/sale-ebarimt';
import { formatTugrik } from '@/lib/money';
import { usePrintFormat } from '@/lib/print-format';
import type { SalesStage } from './pipelines-api';
import { printOrders } from './print-jobs';
import { isVatSale, type MovingOrder, printsOnArrival } from './stage-moves';
import { type MovedOrder, type Mover, unsold } from './use-mover';

/**
 * A move's question — the reason of a CANCEL stage, the organisation of an organisation's VAT
 * receipt (ADR-0302), a yes before a one-press sale or transfer (ADR-0404) — and, after a drag or
 * a move from the menu, the stage's documents with the sale's e-Barimt receipt (ADR-0185).
 */
export function MoveDialogs({ mover }: { mover: Mover }) {
  const { t } = useTranslation();
  return (
    <>
      <OrganizationQuestion mover={mover} />
      <SellDialog
        asked={mover.question === 'SELL' ? mover.pending : null}
        pending={mover.busy}
        problem={mover.problem}
        onConfirm={mover.confirm}
        onClose={mover.cancel}
      />
      <ConfirmDialog
        open={mover.question === 'REASON'}
        title={t('sales.order.cancelTitle')}
        description={t('sales.order.cancelDescription')}
        confirmLabel={t('sales.order.cancel')}
        disabled={!mover.reason.trim()}
        pending={mover.busy}
        problem={mover.problem}
        onConfirm={() => mover.confirm()}
        onClose={() => mover.cancel()}
      >
        <FormField label={t('sales.order.cancelReason')} htmlFor="move-cancel-reason">
          <Textarea
            id="move-cancel-reason"
            rows={2}
            value={mover.reason}
            onChange={(event) => mover.setReason(event.target.value)}
          />
        </FormField>
      </ConfirmDialog>
      <StagePrints mover={mover} />
    </>
  );
}

/** The orders that stayed where they were, each with its reason, until the user closes them. */
export function MoveFailures({ mover }: { mover: Mover }) {
  const { t } = useTranslation();
  if (mover.failures.length === 0) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription>
        <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto">
          {mover.failures.map(({ order, problem }) => (
            <li key={order.id}>
              <span className="font-semibold">
                {order.number ?? t('sales.order.draftNo', { id: order.id })}
                {` · ${order.orderer}: `}
              </span>
              <ProblemText problem={problem} />
            </li>
          ))}
        </ul>
      </AlertDescription>
      <AlertAction>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('common.close')}
          title={t('common.close')}
          onClick={mover.dismissFailures}
        >
          <X />
        </Button>
      </AlertAction>
    </Alert>
  );
}

function OrganizationQuestion({ mover }: { mover: Mover }) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open={mover.question === 'ORGANIZATION'}
      variant="default"
      initialFocus="first"
      title={t('sales.boards.orgReceipt.title')}
      description={t('sales.boards.orgReceipt.description')}
      confirmLabel={t('sales.boards.orgReceipt.confirm')}
      disabled={!mover.buyer || mover.checking}
      pending={mover.busy}
      problem={mover.problem ?? mover.buyerProblem}
      onConfirm={() => mover.confirm()}
      onClose={() => mover.cancel()}
    >
      <FormField label={t('sales.boards.orgReceipt.regNo')} htmlFor="move-org-regno">
        <div className="flex gap-2">
          <Input
            id="move-org-regno"
            value={mover.buyerNo}
            maxLength={20}
            autoComplete="off"
            onChange={(event) => mover.setBuyerNo(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void mover.checkBuyer();
              }
            }}
          />
          <Button
            type="button"
            variant="outline"
            disabled={!mover.buyerNo.trim() || mover.checking}
            onClick={() => void mover.checkBuyer()}
          >
            {t('sales.boards.orgReceipt.check')}
          </Button>
        </div>
      </FormField>
      {mover.buyer ? (
        <div className="flex flex-col gap-1 text-sm">
          <p className="font-medium">
            {t('sales.boards.orgReceipt.found', {
              name: mover.buyer.name,
              tin: mover.buyer.tin,
            })}
          </p>
          {mover.buyer.vatPayer ? null : (
            <p className="text-muted-foreground">{t('sales.boards.orgReceipt.notVatPayer')}</p>
          )}
        </div>
      ) : null}
    </ConfirmDialog>
  );
}

/**
 * One press sells: what is sold, to whom and for how much is said first (ADR-0404), and on which
 * paper its documents print. Enter goes on.
 */
export function SellDialog({
  asked,
  pending,
  problem,
  onConfirm,
  onClose,
}: {
  /**
   * The orders and the SALE or TRANSFER stage they go to; null: nothing is asked. `rest`: those
   * that go with them without being on the screen (a batch under a filter).
   */
  asked: {
    orders: readonly MovedOrder[];
    to: SalesStage;
    staying?: number;
    rest?: readonly MovingOrder[];
  } | null;
  pending: boolean;
  problem: ProblemDetails | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [format, setFormat] = usePrintFormat();
  // What was asked last stays readable while the dialog fades out.
  const [shown, setShown] = useState(asked);
  if (asked && asked !== shown) setShown(asked);
  const orders = unsold(shown?.orders ?? []);
  const [first] = orders;
  const hidden = unsold(shown?.rest ?? []).length;
  const count = orders.length + hidden;
  const total = orders.reduce((sum, order) => sum.plus(order.amount ?? 0), new Decimal(0));
  const prints = shown !== null && printsOnArrival(shown.to);
  const texts =
    `sales.boards.sell.${shown?.to.action === 'TRANSFER' ? 'TRANSFER' : 'SALE'}` as const;
  return (
    <ConfirmDialog
      open={asked !== null}
      variant="default"
      title={t(`${texts}.title`)}
      description={t(`${texts}.description`)}
      confirmLabel={t(prints ? `${texts}.confirmPrint` : `${texts}.confirm`)}
      pending={pending}
      problem={problem}
      onConfirm={onConfirm}
      onClose={onClose}
    >
      <div className="flex items-baseline justify-between gap-3 rounded-lg bg-fill/60 px-3 py-2.5 text-sm">
        <span className="min-w-0">
          {first && count === 1 ? (
            <>
              <span className="font-semibold break-words">{first.orderer}</span>
              <span className="block text-xs text-muted-foreground">
                {first.number ?? t('sales.order.draftNo', { id: first.id })}
              </span>
            </>
          ) : (
            <span className="font-semibold">{t('sales.work.count', { count })}</span>
          )}
        </span>
        {/* The sum of those in sight would read as the sum of all. */}
        {hidden === 0 ? (
          <span className="shrink-0 font-mono text-base font-semibold">
            {formatTugrik(total.toFixed(0))}
          </span>
        ) : null}
      </div>
      <HiddenOrders count={hidden} />
      {shown?.staying ? (
        <p className="text-sm text-warning">
          {t('sales.boards.sell.staying', { count: shown.staying })}
        </p>
      ) : null}
      {shown && isVatSale(shown.to) ? (
        <p className="text-sm text-muted-foreground">{t('sales.boards.sell.receipt')}</p>
      ) : null}
      {prints ? (
        <div>
          <PrintFormatToggle value={format} onChange={setFormat} />
        </div>
      ) : null}
    </ConfirmDialog>
  );
}

/** Orders that go along without being on the screen; nothing when there are none. */
export function HiddenOrders({ count }: { count: number }) {
  const { t } = useTranslation();
  return count > 0 ? (
    <p className="text-sm text-warning">{t('sales.batch.hiddenToo', { count })}</p>
  ) : null;
}

/** What the stage prints, offered after a drag: one press, or Enter, prints it over the board. */
function StagePrints({ mover }: { mover: Mover }) {
  const { t } = useTranslation();
  const [format, setFormat] = usePrintFormat();
  const offered = mover.print;
  const single = offered?.kinds.length === 1;
  const main = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={offered !== null}
      onOpenChange={(open) => (open ? undefined : mover.closePrint())}
    >
      <DialogContent
        guard={false}
        closeLabel={t('common.close')}
        onOpenAutoFocus={(event) => {
          if (!main.current) return;
          event.preventDefault();
          main.current.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('sales.boards.printTitle')}</DialogTitle>
          <DialogDescription>{t('sales.boards.printDescription')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <PrintFormatToggle value={format} onChange={setFormat} />
          {(offered?.kinds ?? []).map((kind, index) => (
            <Button
              key={kind}
              ref={index === 0 ? main : undefined}
              variant={single ? 'default' : 'outline'}
              onClick={() => {
                if (offered) printOrders(kind, [offered.orderId], format);
                if (single) mover.closePrint();
              }}
            >
              <Printer />
              {t(`sales.printKinds.${kind}`)}
            </Button>
          ))}
        </div>
        {offered?.ebarimtOrder ? <SaleEbarimt orderNumber={offered.ebarimtOrder} /> : null}
        <DialogFooter closeLabel={t('common.close')} />
      </DialogContent>
    </Dialog>
  );
}
