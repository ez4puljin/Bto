import { Decimal } from '@tugeel/shared/money';
import { movedQty, movementByOrderer } from '@tugeel/shared/sales';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { DocumentBarcode } from '@/components/document-barcode';
import { formatUbDateTime, formatUbMinute } from '@/lib/dayjs';
import { plainDecimal } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { SalesOrder } from './api';
import type { SalesBatch } from './batches-api';
import type { MovementDoc } from './print-jobs';

/**
 * «Хөдөлгөөний баримт» of one warehouse's part (ADR-0411): what it sent, in base units, with the
 * order's number as the door lock's barcode (ADR-0381). The warehouses' printers draw the same paper
 * on the server (`movement-slip.ts`).
 */
export function MovementPaper({
  paper,
  order,
  narrow,
  printedAt,
}: {
  paper: MovementDoc;
  order: SalesOrder;
  narrow: boolean;
  printedAt: number;
}) {
  const { t } = useTranslation();
  const lines = order.lines.filter(
    (line) => line.warehouseId === paper.warehouseId && movedQty(line).gt(0),
  );
  const number = order.number ?? t('sales.order.draftNo', { id: order.id });
  return (
    <Document
      paper={paper}
      name={number}
      door={order.number}
      narrow={narrow}
      printedAt={printedAt}
      about={
        <>
          {paper.orderedByName ? (
            <p>{`${t('sales.movementPaper.orderedBy')}: ${paper.orderedByName}`}</p>
          ) : null}
          {order.note ? <p>{`${t('sales.order.note')}: ${order.note}`}</p> : null}
        </>
      }
    >
      <Goods
        narrow={narrow}
        rows={lines.map((line) => ({
          key: line.id,
          name: line.productName,
          ordered: line.qtyBase,
          picked: movedQty(line).toFixed(),
          unit: line.baseUnitName,
        }))}
      />
    </Document>
  );
}

/**
 * The same document of a batch (ADR-0413): one a warehouse, its goods under the name of the person who
 * ordered them, so the hall hands them out by it. The door lock takes the first of its orders'
 * numbers. `batchMovementSlip` draws it on the warehouses' printers.
 */
export function BatchMovementPaper({
  paper,
  batch,
  narrow,
  printedAt,
}: {
  paper: MovementDoc;
  batch: SalesBatch;
  narrow: boolean;
  printedAt: number;
}) {
  const { t } = useTranslation();
  const own = batch.warehouses.find((entry) => entry.warehouseId === paper.warehouseId);
  const groups = movementByOrderer(batch.orders, own?.products ?? []);
  return (
    <Document
      paper={paper}
      name={t('sales.batch.title', { id: batch.id })}
      door={groups[0]?.orderNumbers[0] ?? null}
      narrow={narrow}
      printedAt={printedAt}
    >
      {groups.map((group, index) => (
        <section key={index} className="mt-2">
          <h3 className="bg-foreground px-1.5 py-0.5 text-[1.15em] font-bold text-background">
            {`${index + 1}. ${group.name ?? t('sales.movementPaper.nobody')}`}
          </h3>
          <p className="text-[0.9em]">{group.orderNumbers.join(', ')}</p>
          <Goods
            narrow={narrow}
            rows={group.products.map((product) => ({
              key: product.productId,
              name: product.productName,
              ordered: product.ordered.toFixed(),
              picked: product.picked.toFixed(),
              unit: product.baseUnitName,
            }))}
          />
        </section>
      ))}
    </Document>
  );
}

/** What paper it is, from which warehouse to which hall, the door lock's barcode and the signatures. */
function Document({
  paper,
  name,
  door,
  narrow,
  printedAt,
  about,
  children,
}: {
  paper: MovementDoc;
  name: string;
  /** The order number the door lock reads. */
  door: string | null;
  narrow: boolean;
  printedAt: number;
  about?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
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
            <h2 className="text-[1.25em] font-bold">{`${t('sales.movementPaper.title')} · ${name}`}</h2>
            <p className="text-[1.1em] font-bold">
              {paper.hallName
                ? t('sales.movementPaper.route', { from: paper.warehouseName, to: paper.hallName })
                : paper.warehouseName}
            </p>
          </div>
          {door ? (
            <DocumentBarcode
              number={door}
              {...(narrow ? { className: 'mt-1 items-center' } : {})}
            />
          ) : null}
        </div>
        {about}
        {paper.reprintOf ? (
          <p className="font-bold">
            {t('sales.movementPaper.reprint', { at: formatUbMinute(paper.reprintOf) })}
          </p>
        ) : null}
        <p>{t('sales.print.printedAt', { at: formatUbDateTime(printedAt) })}</p>
      </header>
      {children}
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

function Goods({
  rows,
  narrow,
}: {
  rows: readonly { key: number; name: string; ordered: string; picked: string; unit: string }[];
  narrow: boolean;
}) {
  const { t } = useTranslation();
  return (
    <ol className="divide-y divide-dashed divide-foreground/50">
      {rows.map((row, index) => (
        <li
          key={row.key}
          className={cn(
            'break-inside-avoid py-1',
            !narrow && 'flex items-baseline justify-between gap-6',
          )}
        >
          <span className="font-semibold">{`${index + 1}. ${row.name}`}</span>
          <span className="flex items-baseline justify-between gap-4">
            <span className="text-[0.9em]">
              {new Decimal(row.picked).eq(row.ordered)
                ? ''
                : t('sales.movementPaper.ordered', { qty: plainDecimal(row.ordered) })}
            </span>
            <span className="text-[1.1em] font-bold whitespace-nowrap">
              {t('sales.order.qtyIn', { qty: plainDecimal(row.picked), unit: row.unit })}
            </span>
          </span>
        </li>
      ))}
    </ol>
  );
}
