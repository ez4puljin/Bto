import { Decimal } from '@tugeel/shared/money';
import { CircleCheck, Copy, Printer, Trash2 } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { ListTable } from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { PanelSection, RecordSheet } from '@/components/record-sheet';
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
 * A sale's lines (ADR-0119), 41rem beside the side cards. The returned count stands only when a line
 * has one (a column of zeros says nothing); with it the line's VAT goes first where there is no
 * room, and the card totals it. A line's discount stands under its amount.
 */
function lineColumns(sale: SaleDetail): ColumnSpec[] {
  return [
    { key: 'product', kind: 'text', min: 10 },
    { key: 'qty', kind: 'qty', width: 6.75 },
    { key: 'unitPrice', kind: 'money', width: 6.75 },
    { key: 'vat', kind: 'money', width: 6.5, drop: 1 },
    { key: 'lineTotal', kind: 'money', width: 7.25 },
    ...(hasReturned(sale) ? [{ key: 'returned', kind: 'qty', width: 6 } satisfies ColumnSpec] : []),
  ];
}

/** A return's lines say whether the goods came back damaged in the same column. */
const hasReturned = (sale: SaleDetail) =>
  sale.kind === 'RETURN' || sale.lines.some((line) => !new Decimal(line.returnedBase).isZero());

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
            {/* The title names the kind; only a return is worth a second look. */}
            {detail.kind === 'RETURN' ? <SaleKindBadge kind={detail.kind} /> : null}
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
 * never sold, a credit sale's debt goes with it (ADR-0382), the VAT receipt is cancelled at the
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
      <Button variant="destructive" size="sm" onClick={() => setOpen(true)}>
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

/** The receipt's own facts: its shift, whom it was written to, its number at the tax office. */
function ReceiptCard({ sale }: { sale: SaleDetail }) {
  const { t } = useTranslation();
  const facts: { label: string; value: ReactNode }[] = [
    {
      label: t('pos.fields.shift'),
      value: (
        <Link
          className="font-mono whitespace-nowrap text-link underline-offset-2 hover:underline"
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
                className="font-mono whitespace-nowrap text-link underline-offset-2 hover:underline"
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
                        className="font-mono whitespace-nowrap text-link underline-offset-2 hover:underline"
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
  ];
  const { ddtd } = sale;
  const copyDdtd = () => {
    if (!ddtd) return;
    void navigator.clipboard?.writeText(ddtd).then(
      () => toast.success(t('pos.sales.ddtdCopied')),
      () => undefined,
    );
  };
  return (
    <section
      aria-label={t('pos.sales.sections.receiptFacts')}
      className="rounded-lg border border-border px-4 py-3 text-[0.8125rem]"
    >
      <dl className="flex flex-col gap-2">
        {facts.map((fact) => (
          <SideRow key={fact.label} label={fact.label}>
            {fact.value}
          </SideRow>
        ))}
        <div className="border-t border-border pt-2">
          <dt className="flex min-h-7 items-center justify-between text-muted-foreground">
            {t('pos.fields.ddtd')}
            {ddtd ? (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t('pos.sales.copyDdtd')}
                onClick={copyDdtd}
              >
                <Copy />
              </Button>
            ) : null}
          </dt>
          <dd className={ddtd ? 'font-mono text-xs tracking-tight break-all' : undefined}>
            {ddtd ?? t('pos.sales.noReceipt')}
          </dd>
        </div>
      </dl>
    </section>
  );
}

/** One line of a side card: what it is on the left, its value on the right. */
function SideRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}

/** What was paid, how the amount is made up and with what it was paid, as on the receipt's foot. */
function MoneyCard({ sale }: { sale: SaleDetail }) {
  const { t } = useTranslation();
  const amounts: [string, string][] = [
    [t('pos.fields.subtotal'), sale.subtotal],
    [t('pos.fields.discount'), sale.discountTotal],
    [t('pos.fields.vat'), sale.vatTotal],
    // The credit tender below says the same.
    ...(sale.creditAmount !== '0.00' && !sale.tenders.some((tender) => tender.kind === 'CREDIT')
      ? [[t('pos.fields.creditAmount'), sale.creditAmount] as [string, string]]
      : []),
  ];
  return (
    <section
      aria-label={t('pos.sales.sections.tenders')}
      className="overflow-hidden rounded-lg border border-border text-[0.8125rem]"
    >
      <div className="border-b border-border bg-canvas px-4 py-3">
        <div className="text-muted-foreground">{t('pos.fields.total')}</div>
        <div className="font-mono text-2xl font-semibold tracking-tight">
          {formatTugrik(sale.total)}
        </div>
      </div>
      <dl className="flex flex-col gap-2 px-4 py-3">
        {amounts.map(([label, amount]) => (
          <SideRow key={label} label={label}>
            <span className="font-mono">{formatTugrik(amount)}</span>
          </SideRow>
        ))}
      </dl>
      {sale.tenders.length > 0 ? (
        <ul className="flex flex-col gap-2.5 border-t border-border px-4 py-3">
          {sale.tenders.map((tender) => (
            <TenderRow key={tender.id} tender={tender} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function TenderRow({ tender }: { tender: SaleDetail['tenders'][number] }) {
  const { t } = useTranslation();
  const change = tender.tendered ? new Decimal(tender.tendered).minus(tender.amount) : null;
  const notes = [
    tender.tendered && change && !change.isZero()
      ? `${t('pos.fields.tendered')} ${formatTugrik(tender.tendered)}`
      : null,
    change && !change.isZero()
      ? `${t('pos.fields.change')} ${formatTugrik(change.toFixed(2))}`
      : null,
    tender.terminalId,
    tender.rrn ? `RRN ${tender.rrn}` : null,
    tender.maskedPan,
  ].filter(Boolean);
  return (
    <li>
      <div className="flex items-baseline justify-between gap-3 text-sm font-medium">
        <span>{t(`pos.tenderKinds.${tender.kind}`)}</span>
        <span className="font-mono">{formatTugrik(tender.amount)}</span>
      </div>
      {notes.length > 0 ? (
        <div className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
          {notes.map((note) => (
            <span key={note} className="whitespace-nowrap">
              {note}
            </span>
          ))}
        </div>
      ) : null}
    </li>
  );
}

/**
 * The goods on the left, the money and the receipt's facts beside them where the sheet is wide
 * enough; on an upright tablet or a till PC the two cards stand side by side above the goods, so
 * the total is always the first thing read. The cards stay in view while a long receipt scrolls.
 */
function SaleBody({ sale }: { sale: SaleDetail }) {
  return (
    <div className="@container">
      <div className="grid gap-5 @4xl:grid-cols-[minmax(0,1fr)_19rem] @4xl:items-start">
        <div className="grid items-start gap-3 @xl:grid-cols-2 @4xl:sticky @4xl:top-0 @4xl:order-last @4xl:grid-cols-1">
          <MoneyCard sale={sale} />
          <ReceiptCard sale={sale} />
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          <SaleSections sale={sale} />
        </div>
      </div>
    </div>
  );
}

/** What the receipt sold, and what followed: goods short on the shelf, returns, a note. */
function SaleSections({ sale }: { sale: SaleDetail }) {
  const { t } = useTranslation();
  const columns = useMemo(() => lineColumns(sale), [sale]);
  const returned = hasReturned(sale);
  return (
    <>
      {sale.creditExcess !== null ? <CreditExcess sale={sale} /> : null}
      <PanelSection title={`${t('pos.sales.sections.lines')} · ${sale.lines.length}`}>
        <div className="overflow-x-auto rounded-lg border border-border">
          <ListTable columns={columns}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('pos.fields.product')}</TableHead>
                <TableHead className="text-right">{t('pos.fields.qty')}</TableHead>
                <TableHead className="text-right">{t('pos.fields.unitPrice')}</TableHead>
                <TableHead className="text-right">{t('pos.fields.vat')}</TableHead>
                <TableHead className="text-right">{t('pos.fields.lineTotal')}</TableHead>
                {!returned ? null : sale.kind === 'SALE' ? (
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
                    <div className="font-medium">{line.productName}</div>
                    <div className="font-mono text-xs text-muted-foreground">{line.productSku}</div>
                  </TableCell>
                  <TableCell className="text-right">
                    <span className="font-mono">{formatQty(line.qty)}</span> {line.uomName}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatTugrik(line.unitPrice)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatTugrik(line.vatAmount)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    <div className="font-semibold">{formatTugrik(line.total)}</div>
                    {new Decimal(line.discountAmount).isZero() ? null : (
                      <div
                        className="text-xs text-muted-foreground"
                        title={t('pos.fields.discount')}
                      >
                        {`−${formatTugrik(line.discountAmount)}`}
                      </div>
                    )}
                  </TableCell>
                  {!returned ? null : sale.kind === 'SALE' ? (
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
                  className="font-mono whitespace-nowrap text-link underline-offset-2 hover:underline"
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
    </>
  );
}
