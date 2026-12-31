import { BOARD_LIMITS, type PrintKind } from '@tugeel/shared/sales';
import { useSyncExternalStore } from 'react';
import type { PrintFormat } from '@/lib/print-format';
import { reportWork } from '@/lib/unfinished-work';
import { batchSheetPath } from './batches-api';
import { batchPrintPath, openPrint, orderPrintPath, orderReprintPath } from './pipelines-api';
import type { TransferPaper } from './transfer-papers-api';

/** A warehouse's part of a pick list: its goods of these orders, or its sheet of a batch (no orders). */
export interface PrintPart {
  warehouseId: number;
  orderIds: readonly number[];
}

/**
 * «Хөдөлгөөний баримт» of one warehouse: of an order, or of a whole batch, its goods by who ordered
 * them (ADR-0413).
 */
export type MovementDoc = Pick<
  TransferPaper,
  'orderId' | 'batchId' | 'warehouseId' | 'warehouseName' | 'hallName' | 'urgent' | 'orderedByName'
> & {
  /** An earlier document printed again: when its goods moved, which the paper then says (ADR-0432). */
  reprintOf?: string;
};

/** The paper a sales screen asked for: a document of some orders, or a batch's sheets (ADR-0280). */
export type PrintJob =
  | {
      sheet: 'ORDERS';
      kind: PrintKind;
      orderIds: readonly number[];
      /** The sales document again from the prepared quantities (ADR-0313): one order. */
      reprint: boolean;
      format: PrintFormat;
    }
  | {
      sheet: 'BATCH';
      batchId: number;
      /** One warehouse's sheet; null: every warehouse's. */
      warehouseId: number | null;
      format: PrintFormat;
    }
  | {
      /** The hall movements' documents, a warehouse's part each (ADR-0411). */
      sheet: 'MOVEMENTS';
      papers: readonly MovementDoc[];
      format: PrintFormat;
    };

export type QueuedJob = PrintJob & {
  id: number;
  /** These parts alone, and by the browser: what a warehouse's printer did not print (ADR-0410). */
  parts?: readonly PrintPart[];
};

/** A queued job of the documents that have a page of their own. */
export type QueuedSheet = Exclude<QueuedJob, { sheet: 'MOVEMENTS' }>;

let queue: readonly QueuedJob[] = [];
reportWork(() => queue.length > 0);
let nextId = 1;
let hosts = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

type PlainJob = Exclude<PrintJob, { sheet: 'MOVEMENTS' }>;

/** The same paper as a page of its own, where nothing prints in place. */
function pathOf(job: PlainJob): string {
  if (job.sheet === 'BATCH') {
    return batchSheetPath(job.batchId, job.format, job.warehouseId ?? undefined);
  }
  const [only] = job.orderIds;
  if (job.orderIds.length === 1 && only !== undefined) {
    return job.reprint
      ? orderReprintPath(only, job.format)
      : orderPrintPath(only, job.kind, job.format);
  }
  return batchPrintPath(job.kind, job.orderIds, job.format);
}

/**
 * Prints over the page that asks (ADR-0404), one job after another; the `PrintHost` of the shell
 * draws them, so a job goes on when its button, its dialog or its page is gone. Without a host (a
 * page outside the shell) the printable page opens in a new tab, as before.
 */
function enqueue(job: PrintJob, parts?: readonly PrintPart[]) {
  if (hosts === 0) {
    // The movement documents are asked for in the shell alone.
    if (job.sheet !== 'MOVEMENTS') openPrint(pathOf(job));
    return;
  }
  queue = [...queue, { ...job, id: nextId++, ...(parts ? { parts } : {}) }];
  emit();
}

/** A document of one or several orders, each on its own sheet; at most 100 in one printout. */
export function printOrders(kind: PrintKind, orderIds: readonly number[], format: PrintFormat) {
  for (let start = 0; start < orderIds.length; start += BOARD_LIMITS.maxPrint) {
    enqueue({
      sheet: 'ORDERS',
      kind,
      orderIds: orderIds.slice(start, start + BOARD_LIMITS.maxPrint),
      reprint: false,
      format,
    });
  }
}

/** «Баримт нөхөж хэвлэх» (ADR-0313). */
export function reprintOrder(orderId: number, format: PrintFormat) {
  enqueue({ sheet: 'ORDERS', kind: 'DELIVERY_NOTE', orderIds: [orderId], reprint: true, format });
}

/** A batch's picking sheets, or one warehouse's (ADR-0280). */
export function printBatchSheets(batchId: number, format: PrintFormat, warehouseId?: number) {
  enqueue({ sheet: 'BATCH', batchId, warehouseId: warehouseId ?? null, format });
}

/** The parts of a printout its warehouses' printers did not print, printed by the browser. */
export function printLeftParts(job: PrintJob, parts: readonly PrintPart[]) {
  enqueue(job, parts);
}

/** Hall movements' documents, a hundred to a printout (ADR-0411). */
export function printMovementPapers(papers: readonly MovementDoc[], format: PrintFormat) {
  for (let start = 0; start < papers.length; start += BOARD_LIMITS.maxPrint) {
    enqueue({
      sheet: 'MOVEMENTS',
      papers: papers.slice(start, start + BOARD_LIMITS.maxPrint),
      format,
    });
  }
}

/** Printed or given up: the next one's turn. */
export function finishPrintJob(id: number) {
  if (!queue.some((job) => job.id === id)) return;
  queue = queue.filter((job) => job.id !== id);
  emit();
}

/** A host is on the screen; the returned function takes it away. */
export function attachPrintHost(): () => void {
  hosts += 1;
  return () => {
    hosts -= 1;
    // Signed out, or the test is over: nobody prints what is left.
    if (hosts === 0) queue = [];
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const current = (): QueuedJob | null => queue[0] ?? null;

export const useCurrentPrintJob = () => useSyncExternalStore(subscribe, current, current);
