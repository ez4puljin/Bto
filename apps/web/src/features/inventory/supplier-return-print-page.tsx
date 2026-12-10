import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { PrintFrame } from '@/components/print-frame';
import { useCompanyName } from '@/features/company/api';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatMnt, formatQty } from '@/lib/money';
import { cn } from '@/lib/utils';
import { unnumberedTitle } from './next-step';
import { type SupplierReturnDetail, useSupplierReturn } from './supplier-returns-api';

/**
 * A supplier return on paper (`/inventory/supplier-returns/:id/print`, ADR-0328): its number and
 * dates, the supplier, the counter account and the transaction's text, every line with its
 * location and who entered it, the total, and «Хүлээлгэн өгсөн» / «Хүлээн авсан» with signatures
 * and dates.
 */
export function SupplierReturnPrintPage() {
  const { t } = useTranslation();
  const id = Number.parseInt(useParams().id ?? '', 10);
  const detail = useSupplierReturn(id);
  const number = detail.data
    ? (detail.data.number ?? unnumberedTitle(t, detail.data.status, detail.data.id))
    : '';
  return (
    <PrintFrame
      ready={detail.data !== undefined}
      error={detail.error}
      title={detail.data ? `${t('inventory.supplierReturns.print.title')} ${number}` : ''}
    >
      {() => (detail.data ? <ReturnSheet detail={detail.data} number={number} /> : null)}
    </PrintFrame>
  );
}

function ReturnSheet({ detail, number }: { detail: SupplierReturnDetail; number: string }) {
  const { t } = useTranslation();
  const companyName = useCompanyName();
  const rows: [string, string][] = [
    [t('inventory.receipt.print.number'), number],
    [t('inventory.supplierReturns.createdOn'), detail.issuedOn],
    [
      t('inventory.supplierReturns.approvedOn'),
      detail.postedAt ? formatUbDateTime(Date.parse(detail.postedAt)) : t('common.none'),
    ],
    [t('inventory.supplierReturns.supplier'), detail.supplierName],
    [t('inventory.supplierReturns.account'), t('inventory.supplierReturns.accountValue')],
    [t('inventory.supplierReturns.note'), detail.note ?? t('common.none')],
  ];
  const cell = 'border border-foreground/60 px-1.5 py-1';
  return (
    <article className="flex flex-col gap-4">
      <header className="flex flex-col gap-2 border-b border-foreground pb-3">
        <p className="font-semibold">{companyName}</p>
        <h1 className="text-center text-lg font-bold">
          {t('inventory.supplierReturns.print.title')}
        </h1>
        {detail.status === 'POSTED' ? null : (
          <p className="text-center font-semibold tracking-widest">
            {t('inventory.issues.print.notPosted')}
          </p>
        )}
        <dl className="grid grid-cols-2 gap-x-6 gap-y-0.5">
          {rows.map(([label, value]) => (
            <div key={label} className="flex gap-2">
              <dt className="text-muted-foreground print:text-foreground">{label}:</dt>
              <dd className="font-medium">{value}</dd>
            </div>
          ))}
        </dl>
      </header>
      <table className="w-full border-collapse text-[0.75rem]">
        <thead>
          <tr className="text-left">
            <th className={cn(cell, 'text-right')}>{t('inventory.receipt.form.lineNo')}</th>
            <th className={cell}>{t('inventory.sku')}</th>
            <th className={cell}>{t('inventory.product')}</th>
            <th className={cell}>{t('inventory.supplierReturns.location')}</th>
            <th className={cell}>{t('inventory.unit')}</th>
            <th className={cn(cell, 'text-right')}>{t('inventory.qty')}</th>
            <th className={cn(cell, 'text-right')}>{t('inventory.supplierReturns.unitPrice')}</th>
            <th className={cn(cell, 'text-right')}>{t('inventory.supplierReturns.amount')}</th>
            <th className={cell}>{t('inventory.supplierReturns.enteredBy')}</th>
          </tr>
        </thead>
        <tbody>
          {detail.lines.map((line, index) => (
            <tr key={line.id}>
              <td className={cn(cell, 'text-right')}>{index + 1}</td>
              <td className={cn(cell, 'font-mono')}>{line.productSku}</td>
              <td className={cell}>{line.productName}</td>
              <td className={cell}>{line.warehouseName}</td>
              <td className={cell}>{line.unitName}</td>
              <td className={cn(cell, 'text-right font-mono')}>{formatQty(line.enteredQty)}</td>
              <td className={cn(cell, 'text-right font-mono')}>
                {line.unitPrice === null ? '' : formatMnt(line.unitPrice)}
              </td>
              <td className={cn(cell, 'text-right font-mono')}>
                {line.amount === null ? '' : formatMnt(line.amount)}
              </td>
              <td className={cell}>{line.createdByName ?? ''}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-semibold">
            <td className={cn(cell, 'text-right')} colSpan={7}>
              {t('inventory.supplierReturns.total')}
            </td>
            <td className={cn(cell, 'text-right font-mono')}>{formatMnt(detail.total)}</td>
            <td className={cell} />
          </tr>
        </tfoot>
      </table>
      <footer className="mt-10 grid grid-cols-2 gap-10">
        {[
          t('inventory.supplierReturns.print.handedOver'),
          t('inventory.supplierReturns.print.received'),
        ].map((label) => (
          <div key={label} className="flex flex-col gap-1">
            <span className="font-medium">{label}:</span>
            <span className="mt-6 border-b border-foreground" />
            <span className="text-center text-xs">{t('inventory.receipt.print.signature')}</span>
            <span className="mt-4 border-b border-foreground" />
            <span className="text-center text-xs">{t('inventory.supplierReturns.print.date')}</span>
          </div>
        ))}
      </footer>
    </article>
  );
}
