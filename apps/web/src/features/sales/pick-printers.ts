import { useQueryClient } from '@tanstack/react-query';
import { type ApiClient, type components, idempotencyKey } from '@tugeel/api-client';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { SALES_KEYS, useReportPickListsPrinted } from './pipelines-api';
import { finishPrintJob, printLeftParts, type PrintPart, type QueuedSheet } from './print-jobs';

type Schemas = components['schemas'];
type PickPrintJob = Schemas['PickPrintJob'];

/** How long the note stands while the printers answer; a slip is out in two or three seconds. */
const WAIT_MS = 15_000;
/** The server gives a slip nobody took up after two minutes: watched a little longer. */
const WATCH_MS = 150_000;
const ASK_MS = 1000;

type Outcome = 'done' | 'failed' | 'waiting';

/** Asks how the slips went until every one ended or the time is over. */
async function outcomes(
  api: ApiClient,
  jobs: readonly PickPrintJob[],
  waitMs: number,
): Promise<Map<number, Outcome>> {
  const until = Date.now() + waitMs;
  const found = new Map<number, Outcome>(jobs.map((job) => [job.jobId, 'waiting']));
  for (;;) {
    const open = jobs.filter((job) => found.get(job.jobId) === 'waiting');
    await Promise.all(
      open.map(async ({ jobId }) => {
        const read = await api
          .GET('/api/v1/print-jobs/{id}', { params: { path: { id: jobId } } })
          .catch(() => undefined);
        const status = read?.data?.status;
        if (status === 'done' || status === 'failed') found.set(jobId, status);
      }),
    );
    if (![...found.values()].includes('waiting') || Date.now() >= until) return found;
    await new Promise((resolve) => setTimeout(resolve, ASK_MS));
  }
}

const names = (parts: readonly { warehouseName: string }[]) =>
  [...new Set(parts.map((part) => part.warehouseName))].join(', ');

export type PrinterStep =
  /** The slips are on their way to the warehouses' printers. */
  | { step: 'sending' }
  /** The browser prints: these parts alone, or everything (null). */
  | { step: 'browser'; parts: readonly PrintPart[] | null };

/**
 * The pick lists of an 80 mm printout on each warehouse's own printer (ADR-0410). The parts no
 * printer takes, or one does not print, are left for the browser; when the server cannot be asked
 * the browser prints everything, as before there were such printers.
 */
export function useWarehousePrinters(job: QueuedSheet): PrinterStep {
  const { t } = useTranslation();
  const api = useApiClient();
  const report = useReportPickListsPrinted();
  const queryClient = useQueryClient();
  const [state, setState] = useState<PrinterStep>({ step: 'sending' });
  const begun = useRef(false);

  useEffect(() => {
    // Once for each printout, whatever React does with the effect: paper cannot be taken back.
    if (begun.current) return;
    begun.current = true;
    const send = async () => {
      const { jobs, left } = unwrap(
        await api.POST('/api/v1/printing/pick-lists', {
          params: { header: idempotencyKey(crypto.randomUUID()) },
          body:
            job.sheet === 'BATCH'
              ? { batchId: job.batchId, warehouseId: job.warehouseId }
              : { orderIds: [...job.orderIds] },
        }),
      );
      const unready = left.filter((part) => part.reason === 'not_ready');
      if (jobs.length === 0) {
        if (unready.length > 0) sayHere(unready);
        setState({ step: 'browser', parts: null });
        return;
      }
      const found = await outcomes(api, jobs, WAIT_MS);
      const of = (outcome: Outcome) => jobs.filter((one) => found.get(one.jobId) === outcome);
      const [done, failed, waiting] = [of('done'), of('failed'), of('waiting')];
      if (done.length > 0) {
        toast.success(t('sales.print.warehousePrinters.sent', { warehouses: names(done) }));
      }
      if (unready.length + failed.length > 0) sayHere([...unready, ...failed]);
      if (waiting.length > 0) {
        toast.warning(t('sales.print.warehousePrinters.waiting', { warehouses: names(waiting) }));
        void watch(waiting);
      }
      const here = [...left, ...failed];
      if (here.length > 0) {
        setState({ step: 'browser', parts: here });
        return;
      }
      // Nothing for the browser, which otherwise tells the server as its dialog opens (ADR-0399).
      const orderIds = job.sheet === 'ORDERS' ? job.orderIds : await batchOrders(job.batchId);
      finishPrintJob(job.id);
      await report(orderIds);
      await queryClient.invalidateQueries({ queryKey: SALES_KEYS.all });
    };
    const sayHere = (parts: readonly { warehouseName: string }[]) =>
      toast.warning(t('sales.print.warehousePrinters.here', { warehouses: names(parts) }));
    const batchOrders = async (id: number) => {
      const read = await api.GET('/api/v1/sales-batches/{id}', { params: { path: { id } } });
      return (read.data?.orders ?? []).map((order) => order.id);
    };
    /** The slips still on their way: one the printer never took is offered here. */
    const watch = async (jobs: readonly PickPrintJob[]) => {
      const found = await outcomes(api, jobs, WATCH_MS);
      for (const lost of jobs.filter((one) => found.get(one.jobId) === 'failed')) {
        toast.warning(
          t('sales.print.warehousePrinters.failed', { warehouse: lost.warehouseName }),
          {
            action: {
              label: t('sales.print.warehousePrinters.printHere'),
              run: () => printLeftParts(job, [lost]),
            },
          },
        );
      }
    };
    send().catch(() => setState({ step: 'browser', parts: null }));
  }, [api, job, queryClient, report, t]);

  return state;
}
