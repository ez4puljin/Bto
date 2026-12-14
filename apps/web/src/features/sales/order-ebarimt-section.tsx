import { useTranslation } from 'react-i18next';
import { formatMnt } from '@/lib/money';
import { QrCode } from '@/pos/components/qr-code';
import { type OrderEbarimt, waiting } from './order-ebarimt';

/**
 * The order's e-Barimt receipt on its sales document (owner 2026-12-14): the type, ДДТД and date,
 * the buyer of a company's receipt, the VAT and city tax, the lottery of a citizen's receipt and
 * the QR code. A receipt not issued yet says so on the screen only; an order without one prints
 * nothing here.
 */
export function OrderEbarimtSection({ ebarimt }: { ebarimt: OrderEbarimt | null }) {
  const { t } = useTranslation();
  if (!ebarimt?.status || ebarimt.status === 'CANCELLED') return null;
  const printable = ebarimt.printable;
  if (!printable) {
    return (
      <p className="mt-3 border-t border-dashed border-foreground pt-2 text-center text-[0.9em] text-muted-foreground print:hidden">
        {waiting(ebarimt) ? t('sales.print.ebarimtWaiting') : t('sales.print.ebarimtNotIssued')}
      </p>
    );
  }
  const { receipt, secrets } = printable;
  const b2b = receipt.receiptType === 'B2B';
  const money = (value: string) => t('pricing.money', { amount: formatMnt(value) });
  const facts: [string, string][] = [
    [t('finance.ebarimtReceipts.sheet.ddtd'), receipt.ddtd ?? ''],
    [t('finance.ebarimtReceipts.sheet.date'), receipt.posapiDate ?? ''],
    ...(b2b
      ? ([
          [t('finance.ebarimtReceipts.sheet.buyer'), receipt.buyerName],
          [t('finance.ebarimtReceipts.sheet.buyerTin'), receipt.customerTin ?? ''],
        ] as [string, string][])
      : []),
    [t('finance.ebarimtReceipts.sheet.total'), money(receipt.total)],
    [t('finance.ebarimtReceipts.sheet.vat'), money(receipt.vatTotal)],
    [t('finance.ebarimtReceipts.sheet.cityTax'), money(receipt.cityTaxTotal)],
  ];
  return (
    <section
      aria-label={t('sales.boards.ebarimtAfter.title')}
      className="mt-3 flex break-inside-avoid flex-col gap-1 border-t border-dashed border-foreground pt-2"
    >
      <p className="text-center font-semibold">
        {`${t('sales.boards.ebarimtAfter.title')} · ${t(`finance.ebarimtReceipts.types.${receipt.receiptType}`)}`}
      </p>
      {printable.copy ? (
        <p className="text-center font-semibold tracking-widest">
          {t('finance.ebarimtReceipts.sheet.copy')}
        </p>
      ) : null}
      <dl className="flex flex-col gap-0.5">
        {facts.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-2">
            <dt>{label}</dt>
            <dd className="text-right font-mono break-all">{value}</dd>
          </div>
        ))}
      </dl>
      {secrets ? (
        <div className="flex flex-col items-center gap-1 pt-1 text-center">
          {/* A company's receipt takes no part in the lottery. */}
          {secrets.lottery && !b2b ? (
            <p className="text-[1.1em] font-semibold">
              {t('finance.ebarimtReceipts.sheet.lottery', { lottery: secrets.lottery })}
            </p>
          ) : null}
          {secrets.qrData ? (
            <QrCode
              data={secrets.qrData}
              label={t('finance.ebarimtReceipts.sheet.qr')}
              className="size-36 print:size-[36mm]"
            />
          ) : null}
        </div>
      ) : (
        <p className="text-center text-[0.85em]">{t('finance.ebarimtReceipts.sheet.copyNote')}</p>
      )}
    </section>
  );
}
