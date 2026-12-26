import type { PipelineKind } from '@tugeel/shared/sales';

/**
 * Whose order it is, as its board names it: the customer's; on a transfer board, where the halls'
 * own staff order, the employee who entered it (owner 2026-12-26) — the hall only when nobody did.
 */
export function ordererOf(
  order: { customerName: string; createdByName: string | null },
  kind: PipelineKind,
): string {
  return kind === 'TRANSFER' ? (order.createdByName ?? order.customerName) : order.customerName;
}
