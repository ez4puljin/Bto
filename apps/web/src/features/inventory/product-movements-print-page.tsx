import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { PrintFrame } from '@/components/print-frame';
import { useCompanyName } from '@/features/company/api';
import { useStockBalanceLines } from '@/features/reports/books/book-api';
import { isZero, quantity, regularQty } from '@/features/reports/books/book-format';
import { formatQty } from '@/lib/money';
import { useWarehouseName } from './helpers';
import { doneAnotherDay, doneTime, movementSums } from './product-movements';

// «Барааны тайлан» on paper (owner 2026-12-26): the movements the window shows, by the same place,
// period and kind; never who counted the product. «PDF» opens the same page under a file's name.

const cell = 'border border-black/30 px-1.5 py-0.5 align-top';
const num = `${cell} text-right tabular-nums`;
const idOf = (value: string | null) => (value ? Number.parseInt(value, 10) : undefined);

export function ProductMovementsPrintPage() {
  const { t } = useTranslation();
  const [search] = useSearchParams();
  const from = search.get('from') ?? '';
  const to = search.get('to') ?? '';
  const type = search.get('type') ?? '';
  const productId = idOf(search.get('productId')) ?? 0;
  const warehouseId = idOf(search.get('warehouseId'));
  const report = useStockBalanceLines(
    { from, to, ...(warehouseId === undefined ? {} : { warehouseIds: [warehouseId] }) },
    { productId },
  );
  const companyName = useCompanyName();
  const warehouseName = useWarehouseName();
  const data = report.data;
  const lines = (data?.rows ?? []).filter((line) => type === '' || line.docType === type);
  const sums = movementSums(lines);
  const typeName = (code: string) => t(`reports.books.docTypes.${code}`, { defaultValue: code });
  return (
    <PrintFrame
      a4Only
      ready={data !== undefined}
      error={report.error}
      title={t('inventory.counts.sheet.movements.print.fileName', {
        sku: data?.sku ?? '',
        from,
        to,
      })}
    >
      {() =>
        data ? (
          <div className="flex flex-col gap-3">
            <header className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <p>{companyName}</p>
                <h1 className="text-base font-semibold">
                  {t('inventory.counts.sheet.movements.print.heading')}
                </h1>
                <p className="text-sm font-medium">{`${data.sku} · ${data.name}`}</p>
              </div>
              <div className="text-right">
                <p>
                  {t('inventory.counts.sheet.movements.print.warehouse', {
                    name:
                      warehouseId === undefined
                        ? t('inventory.allWarehouses')
                        : warehouseName(warehouseId),
                  })}
                </p>
                <p>{t('inventory.counts.sheet.movements.print.period', { from, to })}</p>
                {type ? (
                  <p>
                    {t('inventory.counts.sheet.movements.print.type', { name: typeName(type) })}
                  </p>
                ) : null}
                {data.unit ? (
                  <p>{t('inventory.counts.sheet.movements.print.unit', { name: data.unit })}</p>
                ) : null}
              </div>
            </header>
            <table className="w-full border-collapse text-[0.6875rem] leading-tight">
              <thead>
                <tr className="bg-black/[0.06]">
                  <th className={num}>{t('inventory.counts.sheet.no')}</th>
                  <th className={`${cell} text-left`}>{t('inventory.date')}</th>
                  <th className={`${cell} text-left`}>
                    {t('inventory.counts.sheet.movements.time')}
                  </th>
                  <th className={`${cell} text-left`}>{t('inventory.counts.line.document')}</th>
                  <th className={num}>{t('inventory.counts.sheet.in')}</th>
                  <th className={num}>{t('inventory.counts.sheet.out')}</th>
                  <th className={num}>{t('inventory.counts.sheet.balance')}</th>
                </tr>
              </thead>
              <tbody>
                <tr className="bg-black/[0.03] font-medium">
                  <td className={cell} colSpan={6}>
                    {t('inventory.counts.sheet.opening', { date: from })}
                  </td>
                  <td className={num}>{formatQty(data.openingQty)}</td>
                </tr>
                {lines.map((line, index) => (
                  <Fragment key={`${line.docType}:${line.docId}:${line.warehouseId}:${index}`}>
                    <tr className="break-inside-avoid">
                      <td className={num}>{index + 1}</td>
                      <td className={`${cell} whitespace-nowrap`}>{line.date}</td>
                      <td className={`${cell} whitespace-nowrap`}>{doneTime(line)}</td>
                      <td className={cell}>
                        {`${typeName(line.docType)} ${line.docNumber ?? ''}`.trim()}
                        {warehouseId === undefined ? (
                          <span className="ml-1">{line.warehouseName}</span>
                        ) : null}
                      </td>
                      <td className={num}>{quantity(regularQty(line.inQty, line.freeInQty))}</td>
                      <td className={num}>{quantity(line.outQty)}</td>
                      <td className={num}>{formatQty(line.balanceQty)}</td>
                    </tr>
                    {isZero(line.freeInQty) ? null : (
                      <tr className="break-before-avoid">
                        <td className={`${cell} text-right`} colSpan={4}>
                          {t('reports.books.columns.freeInQty')}
                        </td>
                        <td className={num}>{quantity(line.freeInQty)}</td>
                        <td className={cell} colSpan={2} />
                      </tr>
                    )}
                  </Fragment>
                ))}
                <tr className="font-semibold">
                  <td className={cell} colSpan={4}>
                    {type
                      ? t('inventory.counts.sheet.movements.totalOf', { type: typeName(type) })
                      : t('inventory.counts.sheet.movements.total')}
                  </td>
                  <td className={num}>{formatQty(sums.inQty)}</td>
                  <td className={num}>{formatQty(sums.outQty)}</td>
                  <td className={cell} />
                </tr>
                <tr className="bg-black/[0.06] font-semibold">
                  <td className={cell} colSpan={6}>
                    {t('inventory.counts.sheet.closing', { date: to })}
                  </td>
                  <td className={num}>{formatQty(data.closingQty)}</td>
                </tr>
              </tbody>
            </table>
            {lines.some(doneAnotherDay) ? (
              <p>{t('inventory.counts.sheet.movements.otherDay')}</p>
            ) : null}
            {data.truncated ? <p>{t('reports.prompt.truncated')}</p> : null}
          </div>
        ) : null
      }
    </PrintFrame>
  );
}
