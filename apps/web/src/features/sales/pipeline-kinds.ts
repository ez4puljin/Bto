import type { PipelineKind } from '@tugeel/shared/sales';
import type { SalesBoard } from './pipelines-api';

type PipelineEntry = SalesBoard['pipelines'][number];

const KINDS = ['SALES', 'TRANSFER'] as const;

/**
 * A board's pipelines split into the sales boards and the movement (transfer) boards, in that
 * order, each keeping its position; a kind with no pipeline is left out.
 */
export function pipelinesByKind(
  pipelines: readonly PipelineEntry[],
): { kind: (typeof KINDS)[number]; pipelines: PipelineEntry[] }[] {
  return KINDS.map((kind) => ({
    kind,
    pipelines: pipelines.filter((pipeline) => pipeline.kind === kind),
  })).filter((group) => group.pipelines.length > 0);
}

/**
 * Whether the orders of such a board are paid for. A transfer moves goods between the company's own
 * places: its board, its orders and their papers say nothing of a payment and ask for none (owner
 * 2026-12-28). The order keeps the method it was sent with, for a sales board it may be moved to.
 */
export const takesPayment = (kind: PipelineKind): boolean => kind !== 'TRANSFER';
