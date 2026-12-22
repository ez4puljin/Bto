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
