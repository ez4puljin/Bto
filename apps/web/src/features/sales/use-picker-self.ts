import { useAuthState, useHasPermission } from '@/app/auth-context';

/** Who the signed-in user is, and which warehouses they write and keep (ADR-0126 #2). */
export function usePickerSelf() {
  const auth = useAuthState();
  const lead = useHasPermission('sales.orders.pickLead');
  const me = auth.status === 'authenticated' ? auth.me : null;
  return {
    id: me?.id ?? null,
    lead,
    writes: (warehouseId: number) =>
      me !== null &&
      (me.writableWarehouseIds === null || me.writableWarehouseIds.includes(warehouseId)),
    /** Their own warehouse, named among theirs: whoever may write all of them keeps none. */
    keeps: (warehouseId: number) => me?.writableWarehouseIds?.includes(warehouseId) ?? false,
  };
}
