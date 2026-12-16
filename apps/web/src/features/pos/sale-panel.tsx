import { CircleCheck, Printer, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { ListTable } from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { FactChips, PanelSection, RecordSheet, TotalsGrid } from '@/components/record-sheet';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { printFormatParam, usePrintFormat } from '@/lib/print-format';
import { PrintFormatToggle } from '@/components/print-format-toggle';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { type SaleDetail, usePosMutations, useSale } from './api';
import { EbarimtBadge, SaleKindBadge } from './badges';

/**
 * A sale's lines (ADR-0119): 49.75rem in all, so the sheet shows every column from a till PC's
 * width (54rem inside it). An upright tablet's sheet (40rem) lets the line's VAT and then its
 * discount go (36.75), which the tiles above total, instead of scrolling past the line's amount
 * (ADR-0201). The unit stands after its quantity.
 */
const LINE_COLUMNS: readonly ColumnSpec[] = [
  { key: 'product', kind: 'text', min: 10 },
  { key: 'qty', kind: 'qty', width: 6.75 },
  { key: 'unitPrice', kind: 'money', width: 6.75 },
  { key: 'discount', kind: 'money', width: 6, drop: 2 },
  { key: 'vat', kind: 'money', width: 7, drop: 1 },
  { key: 'lineTotal', kind: 'money', width: 7.25 },
  { key: 'returned', kind: 'qty', width: 6 },
];

/** One sale or return in the panel (`?sale=`): facts, totals, lines, tenders, shortfalls, returns. */
export function SalePanel({ saleId, onClose }: { saleId: number | null; onClose: () => void }) {
  const { t } = useTranslation();
  const sale = useSale(saleId);
  const detail = sale.data;
  return (
    <RecordSheet
      open={saleId !== null}
      onClose={onClose}
      title={
        detail
          ? t('pos.sales.panelTitle', {
              kind: t(`pos.saleKinds.${detail.kind}`),
              number: detail.number,
            })
          : ''
      }
      description={
        detail
          ? [formatUbDateTime(Date.parse(detail.soldAt)), detail.tillCode, detail.cashierName]
              .filter(Boolean)
              .join(' · ')
          : ''
      }
      badges={
        detail ? (
          <>
            <SaleKindBadge kind={detail.kind} />
            <EbarimtBadge status={detail.ebarimtStatus} />
          </>
        ) : null
      }
      actions={detail ? <PanelActions sale={detail} onDeleted={onClose} /> : null}
    >
      <ProblemAlert problem={problemFromError(sale.error)} onRetry={sale.refetch} />
      {detail ? <SaleBody sale={detail} /> : null}
    </RecordSheet>
  );
}

function PanelActions({ sale, onDeleted }: { sale: SaleDetail; onDeleted: () => void }) {
  const { t } = useTranslation();
  const [format, choose] = usePrintFormat();
  const canDelete = useHasPermission('pos.sales.delete');
  // ADR-0367: a plain sale only; the api names why it refuses the rest (a paid debt, a voucher, ...).
  const deletable = canDelete && sale.kind === 'SALE' && sale.returns.length === 0;
  return (
    <>
      {deletable ? <DeleteSale sale={sale} onDeleted={onDeleted} /> : null}
      <PrintFormatToggle value={format} onChange={choose} />
      <Button asChild variant="outline" size="sm">
        <Link to={`/pos/sales/${sale.id}/print?format=${printFormatParam(format)}`} target="_blank">
          <Printer />
          {t('pos.actions.printCopy')}
        </Link>
      </Button>
    </>
  );
}

/**
 * «Устгах» (ADR-0367): a reason is required; the receipt goes to «Архив», the stock reads it as
 * never sold, a credit sale's debt goes with it (ADR-0370), the VAT receipt is cancelled at the
 * tax office, and card or QPay money stays paid.
 */
function DeleteSale({ sale, onDeleted }: { sale: SaleDetail; onDeleted: () => void }) {
  const { t } = useTranslation();
  const { deleteSale } = usePosMutations();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const trimmed = reason.trim();
  // Card, QPay and transfer money stays with the bank; a delete moves no money.
  const paidOutside = sale.tenders.some(
    (tender) => tender.kind === 'CARD' || tender.kind === 'TRANSFER',
  );
  const close = () => {
    setOpen(false);
    setReason('');
    deleteSale.reset();
  };
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Trash2 />
        {t('pos.saleDelete.action')}
      </Button>
      <ConfirmDialog
        open={open}
        title={t('pos.saleDelete.title', { number: sale.number })}
        description={t('pos.saleDelete.hint')}
        confirmLabel={t('pos.saleDelete.confirm')}
        initialFocus="first"
        pending={deleteSale.isPending}
        disabled={trimmed.length === 0}
        problem={problemFromError(deleteSale.error)}
        onClose={close}
        onConfirm={() =>
          deleteSale.mutate(
            { id: sale.id, reason: trimmed },
            {
              onSuccess: (done) => {
                toast.success(t('pos.saleDelete.done', { number: done.number }));
                close();
                onDeleted();
              },
            },
          )
        }
      >
        <div className="grid gap-2">
          {sale.ddtd ? (
            <p className="text-sm text-muted-foreground">
              {t('pos.saleDelete.ebarimtHint', { ddtd: sale.ddtd })}
            </p>
          ) : null}
          {sale.creditCustomerId !== null ? (
            <p className="text-sm font-medium">
              {t('pos.saleDelete.creditHint', {
                customer: sale.creditCustomerName ?? sale.creditCustomerCode ?? '',
                amount: formatTugrik(sale.creditAmount),
              })}
            </p>
          ) : null}
          {paidOutside ? (
            <p className="text-sm font-medium text-warning">{t('pos.saleDelete.moneyHint')}</p>
          ) : null}
          <Label htmlFor="pos-sale-delete-reason">{t('pos.saleDelete.reason')}</Label>
          <Textarea
            id="pos-sale-delete-reason"
            value={reason}
            maxLength={500}
            placeholder={t('pos.saleDelete.reasonPlaceholder')}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
      </ConfirmDialog>
    </>
  );
}

/**
 * A credit sale accepted past its customer's limit or hold (ADR-0109 #7, an offline sale is never
 * refused): the excess, and «Шалгасан» for `pos.manage`.
 */
function CreditExcess({ sale }: { sale: SaleDetail }) {
  const { t } = useTranslation();
  const canManage = useHasPermission('pos.manage');
  const { reviewCredit } = usePosMutations();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-warning-soft px-4 py-3 text-warning">
      <p className="text-sm">
        <span className="font-semibold">{t('pos.fields.creditExcess')}</span>
        {`: ${formatTugrik(sale.creditExcess ?? '0')}`}
        {sale.creditReviewedAt ? (
          <span className="block text-xs">
            {[
              t('pos.sales.creditReviewed', {
                at: formatUbDateTime(Date.parse(sale.creditReviewedAt)),
                by: sale.creditReviewedByName ?? '',
              }),
              sale.creditReviewNote,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        ) : null}
      </p>
      {canManage && !sale.creditReviewedAt ? (
        <Button
          size="sm"
          variant="outline"
          disabled={reviewCredit.isPending}
          onClick={() =>
            reviewCredit.mutate(
              { id: sale.id, note: null },
              { onSuccess: () => toast.success(t('pos.sales.creditReviewDone')) },
            )
          }
        >
          <CircleCheck />
          {t('pos.sales.creditReview')}
        </Button>
      ) : null}
    </div>
  );
}

function SaleBody({ sale }: { sale: SaleDetail }) {
  const { t } = useTranslation();
  const facts = [
    {
      label: t('pos.fields.shift'),
      value: (
        <Link
          className="font-mono text-link underline-offset-2 hover:underline"
          to={`/pos/shifts?shift=${sale.shiftId}`}
        >
          {sale.shiftNumber}
        </Link>
      ),
    },
    { label: t('pos.fields.receiptType'), value: t(`pos.receiptTypes.${sale.receiptType}`) },
    ...(sale.customerTin
      ? [
          {
            label: t('pos.fields.customerTin'),
            value: `${sale.customerTin}${sale.customerName ? ` · ${sale.customerName}` : ''}`,
          },
        ]
      : []),
    ...(sale.approvedByName
      ? [{ label: t('pos.fields.approvedBy'), value: sale.approvedByName }]
      : []),
    ...(sale.refundsSaleId
      ? [
          {
            label: t('pos.fields.refunds'),
            value: (
              <Link
                className="font-mono text-link underline-offset-2 hover:underline"
                to={`/pos/sales?sale=${sale.refundsSaleId}`}
              >
                {sale.refundsSaleNumber ?? String(sale.refundsSaleId)}
              </Link>
            ),
          },
        ]
      : []),
    ...(sale.creditCustomerId !== null
      ? [
          {
            label: t('pos.fields.creditCustomer'),
            value: `${sale.creditCustomerCode ?? ''} · ${sale.creditCustomerName ?? ''}`,
          },
          ...(sale.creditDocNumber
            ? [
                {
                  label: t('pos.fields.creditDoc'),
                  value:
                    sale.invoiceId !== null ? (
                      <Link
                        className="font-mono text-link underline-offset-2 hover:underline"
                        to={`/finance/invoices?invoice=${sale.invoiceId}`}
                      >
                        {sale.creditDocNumber}
                      </Link>
                    ) : (
                      sale.creditDocNumber
                    ),
                },
              ]
            : []),
        ]
      : []),
    { label: t('pos.fields.ddtd'), value: sale.ddtd ?? t('pos.sales.noReceipt') },
  ];
  return (
    <div className="flex flex-col gap-5">
      <FactChips facts={facts} />
      <TotalsGrid
        items={[
          [t('pos.fields.subtotal'), formatTugrik(sale.subtotal)],
          [t('pos.fields.discount'), formatTugrik(sale.discountTotal)],
          [t('pos.fields.total'), formatTugrik(sale.total)],
          [t('pos.fields.vat'), formatTugrik(sale.vatTotal)],
          ...(sale.creditAmount !== '0.00'
            ? [[t('pos.fields.creditAmount'), formatTugrik(sale.creditAmount)] as [string, string]]
            : []),
        ]}
      />
      {sale.creditExcess !== null ? <CreditExcess sale={sale} /> : null}
      <PanelSection title={t('pos.sales.sections.lines')}>
        <div className="overflow-x-auto rounded-lg border border-border">
          <ListTable columns={LINE_COLUMNS}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('pos.fields.product')}</TableHead>
                <TableHead className="text-right">{t('pos.fields.qty')}</TableHead>
                <TableHead className="text-right">{t('pos.fields.unitPrice')}</TableHead>
                <TableHead className="text-right">{t('pos.fields.discount')}</TableHead>
                <TableHead className="text-right">{t('pos.fields.vat')}</TableHead>
                <TableHead className="text-right">{t('pos.fields.lineTotal')}</TableHead>
                {sale.kind === 'SALE' ? (
                  <TableHead className="text-right">{t('pos.fields.returned')}</TableHead>
                ) : (
                  <TableHead>{t('pos.fields.damaged')}</TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {sale.lines.map((line) => (
                <TableRow key={line.id}>
                  <TableCell className="whitespace-normal">
                    <span className="font-mono text-muted-foreground">{line.productSku}</span>{' '}
                    {line.productName}
                  </TableCell>
                  <TableCell className="text-right">
                    <span className="font-mono">{formatQty(line.qty)}</span> {line.uomName}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatTugrik(line.unitPrice)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatTugrik(line.discountAmount)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatTugrik(line.vatAmount)}
                  </TableCell>
                  <TableCell className="text-right font-mono">{formatTugrik(line.total)}</TableCell>
                  {sale.kind === 'SALE' ? (
                    <TableCell className="text-right font-mono">
                      {formatQty(line.returnedBase)}
                    </TableCell>
                  ) : (
                    <TableCell>{line.damaged ? t('common.yes') : t('common.no')}</TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </ListTable>
        </div>
      </PanelSection>
      {/* Sections with nothing to show are left out rather than saying so (ADR-0066). */}
      {sale.tenders.length > 0 ? (
        <PanelSection title={t('pos.sales.sections.tenders')}>
          <ul className="flex max-w-2xl flex-col divide-y divide-border/80 rounded-lg border border-border text-sm">
            {sale.tenders.map((tender) => (
              <li key={tender.id} className="flex flex-wrap justify-between gap-3 px-3 py-2">
                <span>
                  {t(`pos.tenderKinds.${tender.kind}`)}
                  {tender.terminalId ? ` · ${tender.terminalId}` : ''}
                  {tender.rrn ? ` · RRN ${tender.rrn}` : ''}
                  {tender.maskedPan ? ` · ${tender.maskedPan}` : ''}
                </span>
                <span className="font-mono">
                  {formatTugrik(tender.amount)}
                  {tender.tendered
                    ? ` (${t('pos.fields.tendered')} ${formatTugrik(tender.tendered)})`
                    : ''}
                </span>
              </li>
            ))}
          </ul>
        </PanelSection>
      ) : null}
      {sale.shortfalls.length > 0 ? (
        <PanelSection title={t('pos.sales.sections.shortfalls')}>
          <ul className="flex flex-col divide-y divide-border/80 rounded-lg border border-border text-sm">
            {sale.shortfalls.map((shortfall) => (
              <li key={shortfall.id} className="flex flex-wrap justify-between gap-3 px-3 py-2">
                <span>
                  <span className="font-mono text-muted-foreground">{shortfall.productSku}</span>{' '}
                  {shortfall.productName} · {formatQty(shortfall.qtyBase)}
                </span>
                <span className="text-muted-foreground">
                  {shortfall.adjustmentNumber
                    ? t('pos.sales.shortfallHint', { number: shortfall.adjustmentNumber })
                    : t('pos.sales.shortfallNegativeHint')}
                  {shortfall.resolvedAt ? ` · ${t('pos.fields.resolved')}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </PanelSection>
      ) : null}
      {sale.kind === 'SALE' && sale.returns.length > 0 ? (
        <PanelSection title={t('pos.sales.sections.returns')}>
          <ul className="flex max-w-2xl flex-col divide-y divide-border/80 rounded-lg border border-border text-sm">
            {sale.returns.map((entry) => (
              <li key={entry.id} className="flex justify-between gap-3 px-3 py-2">
                <Link
                  className="font-mono text-link underline-offset-2 hover:underline"
                  to={`/pos/sales?sale=${entry.id}`}
                >
                  {entry.number}
                </Link>
                <span className="font-mono">{formatTugrik(entry.total)}</span>
              </li>
            ))}
          </ul>
        </PanelSection>
      ) : null}
      {sale.note ? (
        <PanelSection title={t('pos.fields.note')}>
          <p className="text-sm whitespace-pre-wrap">{sale.note}</p>
        </PanelSection>
      ) : null}
    </div>
  );
}
