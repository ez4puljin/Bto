import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PrintInPlace } from '@/components/print-in-place';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useSalesOrderReprint } from './api';
import { useBatchSheetData } from './batch-sheet-data';
import { BatchSheets } from './batch-sheets';
import { useOrderSheetData } from './order-sheet-data';
import { OrderSheets } from './order-sheets';
import { SALES_KEYS, useOrderBatch, useReportPickListsPrinted } from './pipelines-api';
import {
  attachPrintHost,
  finishPrintJob,
  type PrintJob,
  type QueuedJob,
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
  return job.sheet === 'BATCH' ? (
    <BatchJob key={job.id} job={job} />
  ) : (
    <OrdersJob key={job.id} job={job} />
  );
}

type JobOf<S extends PrintJob['sheet']> = Extract<QueuedJob, { sheet: S }>;

/** Tells the server, then reads the board again: the cards may have moved by themselves (ADR-0399). */
function useReportAndRefresh() {
  const report = useReportPickListsPrinted();
  const queryClient = useQueryClient();
  return (orderIds: readonly number[]) =>
    void report(orderIds).then(() => queryClient.invalidateQueries({ queryKey: SALES_KEYS.all }));
}

function OrdersJob({ job }: { job: JobOf<'ORDERS'> }) {
  const { t } = useTranslation();
  const [printedAt] = useState(() => Date.now());
  const [first] = job.orderIds;
  const plain = useOrderBatch(job.reprint ? [] : job.orderIds);
  const again = useSalesOrderReprint(first ?? 0, { enabled: job.reprint });
  const read = job.reprint ? again : plain;
  // A draft has no prices: it prints no sales document (ADR-0057 #7).
  const orders = (job.reprint ? (again.data ? [again.data] : undefined) : plain.data)?.filter(
    (order) => job.kind === 'PICK_LIST' || order.total !== null,
  );
  const data = useOrderSheetData(job.kind, orders);
  const report = useReportAndRefresh();
  const nothing = orders?.length === 0;
  useEffect(() => {
    if (!nothing) return;
    toast.info(t('sales.work.printDraftsSkipped'));
    finishPrintJob(job.id);
  }, [nothing, job.id, t]);
  const only = orders?.length === 1 ? orders[0] : undefined;
  const name = only
    ? (only.number ?? String(only.id))
    : t('sales.print.batchTitle', { count: orders?.length ?? 0 });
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

function BatchJob({ job }: { job: JobOf<'BATCH'> }) {
  const { t } = useTranslation();
  const [printedAt] = useState(() => Date.now());
  const data = useBatchSheetData(job.batchId, job.warehouseId);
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
