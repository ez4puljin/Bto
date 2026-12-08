import { Printer } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { FormField } from '@/components/form';
import { ProblemAlert } from '@/components/problem-alert';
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
import { openPrint, orderPrintPath } from './pipelines-api';
import { usePrintFormat } from '@/lib/print-format';
import { PrintFormatToggle } from '@/components/print-format-toggle';
import { asksOrganization, type Mover } from './use-mover';

/**
 * A move's question (the reason of a CANCEL stage, the organisation of an organisation's VAT
 * receipt — ADR-0302) and, after it, the stage's documents and the sale's e-Barimt receipt
 * (ADR-0185).
 */
export function MoveDialogs({
  mover,
  showProblem = true,
}: {
  mover: Mover;
  showProblem?: boolean;
}) {
  const { t } = useTranslation();
  const [format, setFormat] = usePrintFormat();
  const organization = mover.pending !== null && asksOrganization(mover.pending.stage);
  return (
    <>
      {showProblem ? (
        <ProblemAlert problem={mover.pending || mover.print ? null : mover.problem} />
      ) : null}
      <ConfirmDialog
        open={organization}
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
      <ConfirmDialog
        open={mover.pending !== null && !organization}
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
      <Dialog
        open={mover.print !== null}
        onOpenChange={(open) => (open ? undefined : mover.closePrint())}
      >
        <DialogContent closeLabel={t('common.close')}>
          <DialogHeader>
            <DialogTitle>{t('sales.boards.printTitle')}</DialogTitle>
            <DialogDescription>{t('sales.boards.printDescription')}</DialogDescription>
          </DialogHeader>
          <div
            className={
              mover.print?.kinds.length === 0 ? 'hidden' : 'flex flex-wrap items-center gap-2'
            }
          >
            <PrintFormatToggle value={format} onChange={setFormat} />
            {(mover.print?.kinds ?? []).map((kind) => (
              <Button
                key={kind}
                variant="outline"
                onClick={() =>
                  mover.print && openPrint(orderPrintPath(mover.print.orderId, kind, format))
                }
              >
                <Printer />
                {t(`sales.printKinds.${kind}`)}
              </Button>
            ))}
          </div>
          {mover.print?.ebarimtOrder ? (
            <SaleEbarimt orderNumber={mover.print.ebarimtOrder} />
          ) : null}
          <DialogFooter closeLabel={t('common.close')} />
        </DialogContent>
      </Dialog>
    </>
  );
}
