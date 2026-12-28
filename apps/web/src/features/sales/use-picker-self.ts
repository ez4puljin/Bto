import { useAuthState, useHasPermission } from '@/app/auth-context';

/**
 * Who the signed-in user is, and which warehouses they write and keep (ADR-0126 #2). The warehouse
 * lead (`sales.orders.pickAll`) prepares every one of them, whatever their write scope (ADR-0415).
 */
export function usePickerSelf() {
  const auth = useAuthState();
  const lead = useHasPermission('sales.orders.pickLead');
  const picks = useHasPermission('sales.orders.pick');
  const everywhere = useHasPermission('sales.orders.pickAll');
  const me = auth.status === 'authenticated' ? auth.me : null;
  const scope = me?.writableWarehouseIds ?? null;
  return {
    id: me?.id ?? null,
    lead,
    /** A keeper of some warehouses: the server shows and lets them change those goods alone. */
    bound: picks && !everywhere && scope !== null,
    writes: (warehouseId: number) =>
      me !== null && (everywhere || scope === null || scope.includes(warehouseId)),
    /** Confirms there without taking the part first: their own warehouse, the lead's every one. */
    keeps: (warehouseId: number) => scope !== null && (everywhere || scope.includes(warehouseId)),
    /** Named among theirs: it stands first. */
    owns: (warehouseId: number) => scope?.includes(warehouseId) ?? false,
  };
}
