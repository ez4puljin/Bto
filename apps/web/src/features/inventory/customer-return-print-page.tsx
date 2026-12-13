import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { PrintFrame } from '@/components/print-frame';
import { useCompanyName } from '@/features/company/api';
import { useCustomerReturn } from '@/features/finance/customer-returns-api';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatMnt, formatQty } from '@/lib/money';

const K = 'inventory.customerReturns';

/**
 * A warehouse return on paper (`/inventory/customer-returns/:id/print`, ADR-0351): the sale it
 * comes from, the customer, each warehouse's lines with the recorded and received quantity and
 * its money, and the signatures: who handed over, the accountant, and each warehouse's keeper.
 * A keeper prints only their own warehouses' part.
 */
export function CustomerReturnPrintPage() {
  const { t } = useTranslation();
  const id = Number.parseInt(useParams().id ?? '', 10);
  const detail = useCustomerReturn(id);
  const companyName = useCompanyName();
  const data = detail.data;
  const cell = 'border border-foreground/70 px-1.5 py-1 align-middle';
  const head = `${cell} bg-muted text-center font-normal print:bg-transparent`;
  const stamp = (at: string | null) => (at ? formatUbDateTime(Date.parse(at)) : '');
  return (
    <PrintFrame
      ready={data !== undefined}
      error={detail.error}
      title={data ? `${t(`${K}.print.title`)} ${data.orderNumber ?? data.invoiceNumber}` : ''}
      autoPrint={false}
    >
      {() =>
        data ? (
          <article className="flex flex-col gap-3 text-sm leading-snug">
            <p className="border-b border-foreground pb-1 font-semibold">{companyName}</p>
            <h1 className="text-center text-lg font-bold">{t(`${K}.print.title`)}</h1>
            <p className="text-center font-semibold tracking-widest">
              {t(`${K}.status.${data.status}`)}
            </p>
            <div className="grid grid-cols-2 gap-x-6 gap-y-1">
              <p>
                <span className="font-semibold">{t(`${K}.customer`)}:</span> {data.customerName}
              </p>
              <p>
                <span className="font-semibold">{t(`${K}.sale`)}:</span>{' '}
                <span className="font-mono">{data.orderNumber ?? data.invoiceNumber}</span>
              </p>
              <p>
                <span className="font-semibold">{t(`${K}.saleDate`)}:</span> {data.saleDate}
              </p>
              <p>
                <span className="font-semibold">{t(`${K}.maker`)}:</span> {data.createdByName}{' '}
                {stamp(data.createdAt)}
              </p>
              <p className="col-span-2">
                <span className="font-semibold">{t(`${K}.reason`)}:</span> {data.reason}
              </p>
            </div>
            {data.parts.map((part) => (
              <section key={part.warehouseId} className="flex flex-col gap-1">
                <p>
                  <span className="font-semibold">{part.warehouseName}</span>
                  {' · '}
                  {t(`${K}.partStatus.${part.status}`)}
                  {part.closedAt ? ` · ${part.closedByName ?? ''} ${stamp(part.closedAt)}` : ''}
                </p>
                <table className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th className={head}>{t('inventory.receipt.form.lineNo')}</th>
                      <th className={head}>{t('inventory.product')}</th>
                      <th className={head}>{t(`${K}.cause`)}</th>
                      <th className={head}>{t(`${K}.recorded`)}</th>
                      <th className={head}>{t(`${K}.received`)}</th>
                      <th className={head}>{t(`${K}.unitPrice`)}</th>
                      <th className={head}>{t(`${K}.amount`)}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.lines
                      .filter((line) => line.warehouseId === part.warehouseId)
                      .map((line) => (
                        <tr key={line.id}>
                          <td className={`${cell} text-right font-mono`}>{line.lineNo}</td>
                          <td className={cell}>
                            <span className="font-mono">{line.productSku}</span> {line.productName}
                          </td>
                          <td className={cell}>
                            {t(line.keeperError ? `${K}.keeperError` : `${K}.complaint`)}
                          </td>
                          <td className={`${cell} text-right font-mono`}>
                            {formatQty(line.qty)} {line.uomName}
                          </td>
                          <td className={`${cell} text-right font-mono`}>
                            {line.qtyReceived === null ? '' : formatQty(line.qtyReceived)}
                          </td>
                          <td className={`${cell} text-right font-mono`}>
                            {formatMnt(line.unitPrice)}
                          </td>
                          <td className={`${cell} text-right font-mono`}>
                            {formatMnt(line.amount)}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td className={`${cell} text-right font-semibold`} colSpan={6}>
                        {t(`${K}.amount`)}
                      </td>
                      <td className={`${cell} text-right font-mono font-semibold`}>
                        {formatMnt(part.amount)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </section>
            ))}
            <p className="text-right font-semibold">
              {t(`${K}.print.total`)}
              {': '}
              <span className="font-mono">{formatMnt(data.amount)}</span>
            </p>
            <div className="mt-8 grid grid-cols-2 gap-x-6 gap-y-10">
              <p className="border-t border-foreground pt-1 text-center">
                {t(`${K}.print.handedOver`)}
              </p>
              <p className="border-t border-foreground pt-1 text-center">
                {t(`${K}.print.accountant`)}
              </p>
              {data.parts.map((part) => (
                <p
                  key={part.warehouseId}
                  className="border-t border-foreground pt-1 text-center"
                >{`${t(`${K}.print.receivedBy`)} (${part.warehouseName})`}</p>
              ))}
            </div>
          </article>
        ) : null
      }
    </PrintFrame>
  );
}
