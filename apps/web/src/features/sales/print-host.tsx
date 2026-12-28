import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PrintInPlace, PrintNote } from '@/components/print-in-place';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { type SalesOrder, useSalesOrderReprint } from './api';
import { useBatchSheetData } from './batch-sheet-data';
import { BatchSheets } from './batch-sheets';
import { useFreshBatches } from './batches-api';
import { BatchMovementPaper, MovementPaper } from './movement-paper';
import { useOrderSheetData } from './order-sheet-data';
import { OrderSheets } from './order-sheets';
import { useWarehousePrinters } from './pick-printers';
import { SALES_KEYS, useOrderBatch, useReportPickListsPrinted } from './pipelines-api';
import {
  attachPrintHost,
  finishPrintJob,
  type PrintJob,
  type PrintPart,
  type QueuedJob,
  type QueuedSheet,
  useCurrentPrintJob,
} from './print-jobs';

/**
 * Draws and prints what the sales screens ask for (`print-jobs.ts`, ADR-0404), one job at a time.
 * It stands in the shell, so a printout is not lost when the card, the dialog or the page that
 * asked for it is gone.
 */
export function PrintHost() {
  const job = useCurrentPrintJob();
  useEffect(() => attachPrintHost(), []);
  if (!job) return null;
  if (job.sheet === 'MOVEMENTS') return <MovementsJob key={job.id} job={job} />;
  // A pick list on the roll goes to each warehouse's own printer first (ADR-0410).
  const toWarehouses =
    job.format === 'MM80' && !job.parts && (job.sheet === 'BATCH' || job.kind === 'PICK_LIST');
  return toWarehouses ? (
    <WarehousePrintersJob key={job.id} job={job} />
  ) : (
    <BrowserJob key={job.id} job={job} parts={job.parts ?? null} />
  );
}

type JobOf<S extends PrintJob['sheet']> = Extract<QueuedJob, { sheet: S }>;
/** What the browser prints of a pick list; null: all of it. */
type Parts = readonly PrintPart[] | null;

function BrowserJob({ job, parts }: { job: QueuedSheet; parts: Parts }) {
  return job.sheet === 'BATCH' ? (
    <BatchJob job={job} parts={parts} />
  ) : (
    <OrdersJob job={job} parts={parts} />
  );
}

function WarehousePrintersJob({ job }: { job: QueuedSheet }) {
  const { t } = useTranslation();
  const state = useWarehousePrinters(job);
  return state.step === 'browser' ? (
    <BrowserJob job={job} parts={state.parts} />
  ) : (
    <PrintNote
      status={t('sales.print.warehousePrinters.sending')}
      onClose={() => finishPrintJob(job.id)}
    />
  );
}

/** The order's lines of the parts that are printed here. */
const linesOf = (order: SalesOrder, parts: readonly PrintPart[]) =>
  order.lines.filter((line) =>
    parts.some((part) => part.warehouseId === line.warehouseId && part.orderIds.includes(order.id)),
  );

/** Tells the server, then reads the board again: the cards may have moved by themselves (ADR-0399). */
function useReportAndRefresh() {
  const report = useReportPickListsPrinted();
  const queryClient = useQueryClient();
  return (orderIds: readonly number[]) =>
    void report(orderIds).then(() => queryClient.invalidateQueries({ queryKey: SALES_KEYS.all }));
}

function OrdersJob({ job, parts }: { job: JobOf<'ORDERS'>; parts: Parts }) {
  const { t } = useTranslation();
  const [printedAt] = useState(() => Date.now());
  const [first] = job.orderIds;
  const plain = useOrderBatch(job.reprint ? [] : job.orderIds, job.kind);
  const again = useSalesOrderReprint(first ?? 0, { enabled: job.reprint });
  const read = job.reprint ? again : plain;
  // A draft has no prices: it prints no sales document (ADR-0057 #7).
  const orders = (job.reprint ? (again.data ? [again.data] : undefined) : plain.data)?.filter(
    (order) => job.kind === 'PICK_LIST' || order.total !== null,
  );
  const sheets = parts
    ? orders
        ?.map((order) => ({ ...order, lines: linesOf(order, parts) }))
        .filter((order) => order.lines.length > 0)
    : orders;
  const data = useOrderSheetData(job.kind, sheets);
  const report = useReportAndRefresh();
  const nothing = sheets?.length === 0;
  useEffect(() => {
    if (!nothing) return;
    toast.info(t('sales.work.printDraftsSkipped'));
    finishPrintJob(job.id);
  }, [nothing, job.id, t]);
  const only = sheets?.length === 1 ? sheets[0] : undefined;
  const name = only
    ? (only.number ?? String(only.id))
    : t('sales.print.batchTitle', { count: sheets?.length ?? 0 });
  return (
    <PrintInPlace
      ready={data.ready}
      status={t(data.waitsForEbarimt ? 'sales.print.waitingEbarimt' : 'sales.print.preparing')}
      problem={problemFromError(read.error)}
      onRetry={read.refetch}
      title={`${name} · ${t(`sales.printKinds.${job.kind}`)}`}
      format={job.format}
      {...(job.kind === 'PICK_LIST'
        ? { onPrint: () => report((orders ?? []).map((order) => order.id)) }
        : {})}
      onDone={() => finishPrintJob(job.id)}
    >
      <OrderSheets
        kind={job.kind}
        reprint={job.reprint}
        data={data}
        narrow={job.format === 'MM80'}
        printedAt={printedAt}
      />
    </PrintInPlace>
  );
}

function BatchJob({ job, parts }: { job: JobOf<'BATCH'>; parts: Parts }) {
  const { t } = useTranslation();
  const [printedAt] = useState(() => Date.now());
  const batch = useBatchSheetData(job.batchId, job.warehouseId);
  const data = parts
    ? {
        ...batch,
        warehouses: batch.warehouses.filter((entry) =>
          parts.some((part) => part.warehouseId === entry.warehouseId),
        ),
      }
    : batch;
  const report = useReportAndRefresh();
  return (
    <PrintInPlace
      ready={data.ready}
      status={t('sales.print.preparing')}
      problem={problemFromError(data.error)}
      onRetry={data.retry}
      title={t('sales.batch.sheet.printTitle', { id: job.batchId })}
      format={job.format}
      onPrint={() => report(data.orderIds)}
      onDone={() => finishPrintJob(job.id)}
    >
      <BatchSheets data={data} narrow={job.format === 'MM80'} printedAt={printedAt} />
    </PrintInPlace>
  );
}

/**
 * Hall movements' documents, each warehouse's part on a sheet of its own (ADR-0411): an order's, or a
 * batch's by who ordered the goods (ADR-0413).
 */
function MovementsJob({ job }: { job: JobOf<'MOVEMENTS'> }) {
  const { t } = useTranslation();
  const [printedAt] = useState(() => Date.now());
  const orderIds = [
    ...new Set(job.papers.flatMap((paper) => (paper.batchId === null ? [paper.orderId] : []))),
  ];
  const batchIds = [...new Set(job.papers.flatMap((paper) => paper.batchId ?? []))];
  const single = useOrderBatch(orderIds);
  const together = useFreshBatches(batchIds);
  const orders = new Map(single.data?.map((order) => [order.id, order]));
  const batches = new Map(together.data?.map((batch) => [batch.id, batch]));
  const read =
    (orderIds.length === 0 || single.data !== undefined) &&
    (batchIds.length === 0 || together.data !== undefined);
  const sheets = !read
    ? []
    : job.papers.flatMap((paper) => {
        const batch = paper.batchId === null ? null : (batches.get(paper.batchId) ?? null);
        const order = paper.batchId === null ? (orders.get(paper.orderId) ?? null) : null;
        return batch || order ? [{ paper, batch, order }] : [];
      });
  const look = { narrow: job.format === 'MM80', printedAt };
  const nothing = read && sheets.length === 0;
  useEffect(() => {
    if (nothing) finishPrintJob(job.id);
  }, [nothing, job.id]);
  return (
    <PrintInPlace
      ready={sheets.length > 0}
      status={t('sales.print.preparing')}
      problem={problemFromError(single.error ?? together.error)}
      onRetry={() => (single.error ? single.refetch() : together.refetch())}
      title={t('sales.movementPaper.title')}
      format={job.format}
      onDone={() => finishPrintJob(job.id)}
    >
      {sheets.map(({ paper, batch, order }, index) => (
        <section key={index} className={index < sheets.length - 1 ? 'break-after-page' : undefined}>
          {batch ? <BatchMovementPaper batch={batch} paper={paper} {...look} /> : null}
          {order ? <MovementPaper order={order} paper={paper} {...look} /> : null}
        </section>
      ))}
    </PrintInPlace>
  );
}
