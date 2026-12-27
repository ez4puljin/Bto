import { Decimal } from '@tugeel/shared/money';
import { useTranslation } from 'react-i18next';
import { DocumentBarcode } from '@/components/document-barcode';
import { formatUbDateTime } from '@/lib/dayjs';
import { plainDecimal } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { SalesOrder } from './api';
import type { TransferPaper } from './transfer-papers-api';

/**
 * «Хөдөлгөөний баримт» of one warehouse's part (ADR-0411): what it prepared, in base units, with the
 * order's number as the door lock's barcode (ADR-0381). The warehouses' printers draw the same paper
 * on the server (`movement-slip.ts`).
 */
export function MovementPaper({
  paper,
  order,
  narrow,
  printedAt,
}: {
  paper: TransferPaper;
  order: SalesOrder;
  narrow: boolean;
  printedAt: number;
}) {
  const { t } = useTranslation();
  const lines = order.lines.filter(
    (line) => line.warehouseId === paper.warehouseId && new Decimal(line.qtyPicked ?? '0').gt(0),
  );
  const number = order.number ?? t('sales.order.draftNo', { id: order.id });
  return (
    <div className={narrow ? undefined : 'text-sm'}>
      <header className={cn('border-b border-foreground pb-2', !narrow && 'mb-2')}>
        {paper.urgent ? (
          <p className="mb-1 bg-foreground py-0.5 text-center text-[1.4em] font-bold text-background uppercase">
            {t('sales.priority.urgent')}
          </p>
        ) : null}
        <div className={narrow ? undefined : 'flex items-start justify-between gap-4'}>
          <div>
            <h2 className="text-[1.25em] font-bold">{`${t('sales.movementPaper.title')} · ${number}`}</h2>
            <p className="text-[1.1em] font-bold">
              {paper.hallName
                ? t('sales.movementPaper.route', { from: paper.warehouseName, to: paper.hallName })
                : paper.warehouseName}
            </p>
          </div>
          {order.number ? (
            <DocumentBarcode
              number={order.number}
              {...(narrow ? { className: 'mt-1 items-center' } : {})}
            />
          ) : null}
        </div>
        {paper.orderedByName ? (
          <p>{`${t('sales.movementPaper.orderedBy')}: ${paper.orderedByName}`}</p>
        ) : null}
        {order.note ? <p>{`${t('sales.order.note')}: ${order.note}`}</p> : null}
        <p>{t('sales.print.printedAt', { at: formatUbDateTime(printedAt) })}</p>
      </header>
      <ol className="divide-y divide-dashed divide-foreground/50">
        {lines.map((line, index) => (
          <li
            key={line.id}
            className={cn(
              'break-inside-avoid py-1',
              !narrow && 'flex items-baseline justify-between gap-6',
            )}
          >
            <span className="font-semibold">{`${index + 1}. ${line.productName}`}</span>
            <span className="flex items-baseline justify-between gap-4">
              <span className="text-[0.9em]">
                {new Decimal(line.qtyPicked ?? '0').eq(line.qtyBase)
                  ? ''
                  : t('sales.movementPaper.ordered', { qty: plainDecimal(line.qtyBase) })}
              </span>
              <span className="text-[1.1em] font-bold whitespace-nowrap">
                {t('sales.order.qtyIn', {
                  qty: plainDecimal(line.qtyPicked ?? '0'),
                  unit: line.baseUnitName,
                })}
              </span>
            </span>
          </li>
        ))}
      </ol>
      <div
        className={cn(
          'border-t border-foreground pt-6',
          narrow ? 'space-y-6' : 'grid grid-cols-2 gap-8',
        )}
      >
        <p>{`${t('sales.movementPaper.handedOver')}: ____________________`}</p>
        <p>{`${t('sales.movementPaper.received')}: ____________________`}</p>
      </div>
    </div>
  );
}
