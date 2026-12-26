import { useBatchShelves, useSalesBatch } from './batches-api';

/**
 * What a batch's picking sheets are drawn from (ADR-0280): the batch as the server has it now —
 * never the copy an earlier screen read —, its warehouses (or the one asked) and their shelves.
 */
export function useBatchSheetData(id: number | null, warehouseId: number | null) {
  const batch = useSalesBatch(id, { fresh: true });
  const current = batch.isFetchedAfterMount ? batch.data : undefined;
  const warehouses = (current?.warehouses ?? []).filter(
    (entry) => warehouseId === null || entry.warehouseId === warehouseId,
  );
  const shelves = useBatchShelves(
    current ? id : null,
    warehouses.map((entry) => entry.warehouseId),
  );
  return {
    ready: current !== undefined && !shelves.isPending,
    error: batch.error ?? shelves.error,
    retry: () => Promise.all([batch.refetch(), shelves.refetch()]),
    batch: current,
    orderIds: (current?.orders ?? []).map((order) => order.id),
    warehouses,
    /** The proposed shelf of a product in a warehouse; empty when it has none. */
    binCodeOf(warehouse: number, productId: number): string {
      const info = shelves.data?.get(warehouse)?.find((entry) => entry.productId === productId);
      return info?.bins.find((bin) => bin.id === info.proposedBinId)?.code ?? '';
    },
  };
}

export type BatchSheetData = ReturnType<typeof useBatchSheetData>;
