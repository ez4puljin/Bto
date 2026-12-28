import type { salesOrders } from '../schema';
import type { Access, PipelineView, StageView } from './sales-access.service';

// When a hall movement goes to the warehouses (ADR-0413), read by the table and by the order itself.

type OrderRow = typeof salesOrders.$inferSelect;

export const liveStages = (pipeline: PipelineView) =>
  pipeline.stages.filter((stage) => stage.archivedAt === null);

/** The stage a sent order's card stands on, as `SalesCardAdvanceService.sentInTx` finds it. */
export function sentStageOf(pipeline: PipelineView): StageView | undefined {
  const stages = liveStages(pipeline);
  return (
    stages.find((stage) => stage.id === pipeline.printedStageId) ??
    stages.find(
      (stage) => stage.printPickList && ['NONE', 'CONFIRM', 'PICK'].includes(stage.action),
    ) ??
    stages.find((stage) => stage.action === 'CONFIRM')
  );
}

/** Nobody sent it to the warehouses: a draft, or confirmed and before the printed stage. */
export function isWaiting(
  order: Pick<OrderRow, 'status' | 'stageId' | 'batchId'>,
  pipeline: PipelineView,
): boolean {
  if (order.batchId !== null) return false;
  if (order.status === 'DRAFT') return true;
  if (order.status !== 'CONFIRMED') return false;
  const stages = liveStages(pipeline);
  const sent = sentStageOf(pipeline);
  if (!sent) return false;
  return stages.findIndex((stage) => stage.id === order.stageId) < stages.indexOf(sent);
}

/** Sending moves the card into the sent stage and past the confirming ones before it. */
export function maySend(access: Access, pipeline: PipelineView): boolean {
  const stages = liveStages(pipeline);
  const sent = sentStageOf(pipeline);
  if (!sent) return false;
  return stages
    .slice(0, stages.indexOf(sent) + 1)
    .filter((stage) => stage === sent || stage.action === 'CONFIRM')
    .every((stage) => access.stageRights(pipeline, stage).move);
}
