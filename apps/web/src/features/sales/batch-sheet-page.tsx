import { Decimal } from '@tugeel/shared/money';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import { PrintFrame } from '@/components/print-frame';
import { formatUbMinute } from '@/lib/dayjs';
import { formatQty } from '@/lib/money';
import { cn } from '@/lib/utils';
import {
  type BatchWarehouse,
  type SalesBatch,
  useBatchShelves,
  useSalesBatch,
} from './batches-api';
import { useReportPickListsPrinted } from './pipelines-api';

/**
 * «Ачилтаар бэлдэх» on paper (ADR-0280): one A4 sheet per warehouse (`?warehouseId=` for one). The
 * sheet names the warehouse and who prepares it, lists the orderers by number («1. А тасаг —
 * Энхбаяр»), then each product once in shelf order with the total to pick and, under its name,
 * every orderer's share by that number; an empty «Бэлдсэн» column to write in; the signatures.
 */
export function BatchSheetPrintPage() {
  const { t } = useTranslation();
  const id = Number.parseInt(useParams().id ?? '', 10);
  const [search] = useSearchParams();
  const only = Number.parseInt(search.get('warehouseId') ?? '', 10);
  const batch = useSalesBatch(Number.isFinite(id) ? id : null);
  const warehouses = (batch.data?.warehouses ?? []).filter(
    (entry) => !(only > 0) || entry.warehouseId === only,
  );
  const shelves = useBatchShelves(
    batch.data ? id : null,
    warehouses.map((entry) => entry.warehouseId),
  );
  const ready = batch.data !== undefined && !shelves.isPending;
  const printedAt = new Date().toISOString();
  const reportPrinted = useReportPickListsPrinted();
  return (
    <PrintFrame
      ready={ready}
      error={batch.error ?? shelves.error}
      title={t('sales.batch.sheet.printTitle', { id })}
      onPrint={() => reportPrinted((batch.data?.orders ?? []).map((order) => order.id))}
    >
      {(narrow) =>
        batch.data
          ? warehouses.map((warehouse, index) => (
              <section
                key={warehouse.warehouseId}
                className={
                  index < warehouses.length - 1
                    ? cn('break-after-page print:mb-0', narrow ? 'mb-6' : 'mb-10')
                    : undefined
                }
              >
                <Sheet
                  batch={batch.data}
                  warehouse={warehouse}
                  binCodeOf={(productId) => {
                    const info = shelves.data
                      ?.get(warehouse.warehouseId)
                      ?.find((entry) => entry.productId === productId);
                    if (!info) return '';
                    return info.bins.find((bin) => bin.id === info.proposedBinId)?.code ?? '';
                  }}
                  narrow={narrow}
                  printedAt={printedAt}
                />
              </section>
            ))
          : null
      }
    </PrintFrame>
  );
}

function Sheet({
  batch,
  warehouse,
  binCodeOf,
  narrow,
  printedAt,
}: {
  batch: SalesBatch;
  warehouse: BatchWarehouse;
  binCodeOf: (productId: number) => string;
  narrow: boolean;
  printedAt: string;
}) {
  const { t } = useTranslation();
  const orders = new Map(batch.orders.map((order) => [order.id, order]));
  // The orderers of this warehouse, numbered in the batch's order: the shares name them by number.
  const numberOf = new Map(warehouse.orderIds.map((orderId, index) => [orderId, index + 1]));
  const nameOf = (orderId: number) => {
    const order = orders.get(orderId);
    if (!order) return String(orderId);
    return order.createdByName
      ? t('sales.batch.sheet.orderer', {
          customer: order.customerName,
          author: order.createdByName,
        })
      : order.customerName;
  };
  const products = [...warehouse.products].sort((a, b) => {
    const byBin = binCodeOf(a.productId).localeCompare(binCodeOf(b.productId), 'mn');
    return byBin !== 0 ? byBin : a.productName.localeCompare(b.productName, 'mn');
  });
  const preparedBy = warehouse.pickerNames.join(', ');
  return (
    <article className="flex flex-col gap-3">
      <header className="border-b border-foreground pb-1.5">
        <h1 className={narrow ? 'font-bold' : 'text-lg font-bold'}>
          {t('sales.batch.sheet.heading', { warehouse: warehouse.warehouseName })}
        </h1>
        <p className="flex flex-wrap justify-between gap-x-4 text-xs">
          <span className="font-semibold">{t('sales.batch.sheet.batch', { id: batch.id })}</span>
          <span>
            {t('sales.batch.sheet.place', {
              pipeline: batch.pipelineName ?? '',
              stage: batch.stageName ?? '',
            })}
          </span>
          <span>{t('sales.batch.sheet.printedAt', { date: formatUbMinute(printedAt) })}</span>
        </p>
        <p className="mt-1 text-sm">
          <span className="font-semibold">
            {t('sales.batch.sheet.preparedBy', { warehouse: warehouse.warehouseName })}
          </span>{' '}
          {preparedBy ? (
            <span>{preparedBy}</span>
          ) : (
            <span className="inline-block w-48 border-b border-foreground align-bottom" />
          )}
        </p>
      </header>
      <section className="break-inside-avoid text-xs">
        <h2 className="mb-1 font-semibold">{t('sales.batch.sheet.orderers')}</h2>
        <ol className="grid grid-cols-1 gap-x-6 gap-y-0.5 sm:grid-cols-2 print:grid-cols-2">
          {warehouse.orderIds.map((orderId) => {
            const order = orders.get(orderId);
            return (
              <li key={orderId} className="flex gap-1">
                <span className="w-5 shrink-0 text-right font-semibold">{`${numberOf.get(orderId)}.`}</span>
                <span className="min-w-0">
                  <span className="font-medium">{nameOf(orderId)}</span>
                  {order?.number ? (
                    <span className="ml-1 font-mono text-muted-foreground">
                      {t('sales.batch.sheet.ordererNo', { number: order.number })}
                    </span>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ol>
        <p className="mt-1 text-muted-foreground">
          {t('sales.batch.sheet.summary', {
            orders: warehouse.orderIds.length,
            products: warehouse.products.length,
          })}
        </p>
      </section>
      <table className="w-full border-collapse text-xs leading-tight">
        <thead>
          <tr className="border-b border-foreground">
            <th className="w-6 px-1 py-1 text-right font-semibold">
              {t('sales.batch.sheet.columns.no')}
            </th>
            <th className="px-1 py-1 text-left font-semibold">
              {t('sales.batch.sheet.columns.bin')}
            </th>
            <th className="px-1 py-1 text-left font-semibold">
              {t('sales.batch.sheet.columns.sku')}
            </th>
            <th className="px-1 py-1 text-left font-semibold">
              {t('sales.batch.sheet.columns.product')}
            </th>
            <th className="px-1 py-1 text-right font-semibold">
              {t('sales.batch.sheet.columns.total')}
            </th>
            <th className="w-[16%] px-1 py-1 text-left font-semibold">
              {t('sales.batch.sheet.columns.picked')}
            </th>
          </tr>
        </thead>
        <tbody>
          {products.map((product, index) => (
            <tr
              key={product.productId}
              className="break-inside-avoid border-b border-foreground/40 align-top"
            >
              <td className="px-1 py-1.5 text-right">{index + 1}</td>
              <td className="px-1 py-1.5 font-mono">{binCodeOf(product.productId)}</td>
              <td className="px-1 py-1.5 font-mono">{product.productSku}</td>
              <td className="px-1 py-1.5">
                <span className="font-medium">{product.productName}</span>
                {product.shares.length > 0 ? (
                  <ul className="mt-0.5 text-[0.7rem] text-muted-foreground print:text-foreground">
                    {product.shares.map((share) => (
                      <li key={share.lineId} className="flex justify-between gap-3">
                        <span className="min-w-0 truncate">
                          {t('sales.batch.sheet.share', {
                            index: numberOf.get(share.orderId) ?? '',
                            name: nameOf(share.orderId),
                          })}
                        </span>
                        {/* Once the warehouse confirmed, each orderer's share is what was prepared
                            for them, the ordered count beside it when it differs (owner 2026-12-21:
                            the sheet goes with the goods when they are handed over). */}
                        <span className="shrink-0 font-mono">
                          {share.qtyPicked !== null &&
                          !new Decimal(share.qtyPicked).eq(share.qtyBase) ? (
                            <span className="mr-1.5 text-muted-foreground print:text-foreground">
                              {t('sales.batch.sheet.orderedWas', {
                                qty: formatQty(share.qtyBase),
                              })}
                            </span>
                          ) : null}
                          {`${formatQty(share.qtyPicked ?? share.qtyBase)} ${product.baseUnitName}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </td>
              <td className="px-1 py-1.5 text-right font-mono text-sm font-semibold whitespace-nowrap">
                {`${formatQty(product.qtyBase)} ${product.baseUnitName}`}
              </td>
              <td className="border-l border-foreground/40 px-1 py-1.5 font-mono">
                {product.qtyPicked !== null ? formatQty(product.qtyPicked) : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {products.length === 0 ? <p>{t('sales.batch.sheet.empty')}</p> : null}
      <footer className="mt-6 grid grid-cols-3 gap-x-8 gap-y-6 break-inside-avoid text-xs">
        <p className="border-b border-foreground pb-1">
          {t('sales.batch.sheet.signatures.prepared')}
        </p>
        <p className="border-b border-foreground pb-1">
          {t('sales.batch.sheet.signatures.checked')}
        </p>
        <p className="border-b border-foreground pb-1">
          {t('sales.batch.sheet.signatures.received')}
        </p>
      </footer>
    </article>
  );
}
