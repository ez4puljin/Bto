import type { PrintKind } from '@tugeel/shared/sales';
import { useCompany, useCompanyName } from '@/features/company/api';
import { useWarehouses } from '@/features/identity/api';
import { useWarehouseName } from '@/features/inventory/helpers';
import type { SalesOrder } from './api';
import { useDocumentLayouts } from './document-templates-api';
import { useOrderEbarimt } from './order-ebarimt';
import { useTransferBoards } from './pipelines-api';

/**
 * What the sheets of some orders' document need beside the orders themselves (ADR-0058): the
 * warehouse names, the company, each pipeline's template (ADR-0143), which of them are transfer
 * boards, with the stages of the door lock's barcode (ADR-0381), and, on a sales document, the
 * orders' e-Barimt receipts, waited for a little (ADR-0352). `ready` once all of them are in.
 */
export function useOrderSheetData(kind: PrintKind, orders: readonly SalesOrder[] | undefined) {
  const warehouses = useWarehouses();
  const warehouseName = useWarehouseName();
  const company = useCompany();
  const companyName = useCompanyName();
  const pipelineIds = (orders ?? []).map((order) => order.pipelineId);
  const layouts = useDocumentLayouts(pipelineIds);
  const transfers = useTransferBoards(pipelineIds);
  const ebarimt = useOrderEbarimt(
    (orders ?? []).flatMap((order) => (order.number ? [order.number] : [])),
    kind === 'DELIVERY_NOTE' && orders !== undefined,
  );
  const loaded =
    (orders?.length ?? 0) > 0 &&
    !warehouses.isPending &&
    !company.isPending &&
    !layouts.isPending &&
    !transfers.isPending;
  return {
    ready: loaded && ebarimt.settled,
    /** Everything is in but the VAT receipts. */
    waitsForEbarimt: loaded && !ebarimt.settled,
    orders: orders ?? [],
    warehouseName,
    company: {
      name: companyName,
      tin: company.data?.tin ?? null,
      registerNo: company.data?.registerNo ?? null,
    },
    layoutOf: layouts.layoutOf,
    makesMovement: (order: SalesOrder) =>
      order.stageId !== null && transfers.movementStageIds.has(order.stageId),
    /** Its papers may say how it is paid: not a transfer board's (`takesPayment`). */
    showsPayment: (order: SalesOrder) =>
      order.pipelineId === null || !transfers.pipelineIds.has(order.pipelineId),
    ebarimtOf: ebarimt.of,
  };
}

export type OrderSheetData = ReturnType<typeof useOrderSheetData>;
