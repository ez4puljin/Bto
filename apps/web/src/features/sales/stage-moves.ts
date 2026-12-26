import { type OrderStatus, type PickStatus, SOLD_STATUSES } from '@tugeel/shared/sales';
import type { SalesStage } from './pipelines-api';

/**
 * ADR-0129: a card moves one stage at a time, among the pipeline's live stages in their order; a
 * CANCEL stage takes it from anywhere; the holder of sales.orders.moveAny moves it anywhere. The
 * target must still let the role move cards into it.
 */
export function canMoveTo(
  live: readonly SalesStage[],
  from: SalesStage,
  to: SalesStage,
  moveAny: boolean,
): boolean {
  if (to.id === from.id || !to.canMove) return false;
  if (moveAny || to.action === 'CANCEL') return true;
  // ADR-0302: VAT stages side by side are alternatives; a card steps over the other one.
  const path = live.filter(
    (stage) => !isVatSale(stage) || stage.id === from.id || stage.id === to.id,
  );
  const a = path.findIndex((stage) => stage.id === from.id);
  const b = path.findIndex((stage) => stage.id === to.id);
  return a >= 0 && b >= 0 && Math.abs(a - b) === 1;
}

/** What a one-press step looks at in a stage. */
type StepStage = Pick<SalesStage, 'action' | 'ebarimt'>;

/** ADR-0185: a stage whose sale prepares the order's VAT receipt. */
export const isVatSale = (stage: StepStage) => stage.action === 'SALE' && stage.ebarimt;

/** The goods leave there: they are sold, or moved into the pipeline's store. */
export const issuesStock = (stage: StepStage) =>
  stage.action === 'SALE' || stage.action === 'TRANSFER';

/** The stage prices an order and reserves its goods. */
const isConfirming = (stage: StepStage) => stage.action === 'CONFIRM';

/** The stage prints documents as a card arrives (a VAT sale always prints its sales document). */
export const printsOnArrival = (
  stage: StepStage & Pick<SalesStage, 'printPickList' | 'printDeliveryNote'>,
) => stage.printPickList || stage.printDeliveryNote || isVatSale(stage);

/**
 * Where a card goes on to with one press (ADR-0404): the live stage after its own, past the CANCEL
 * ones; two VAT stages side by side are both offered, the user picks the receipt, and a card sold
 * on one of them goes past the other (ADR-0302). A stage the user may not move cards into is never
 * stepped over: nothing is offered then, nor on a cancelled card. A draft that stands right before
 * the sale was never confirmed, so nothing is reserved and no warehouse prepares it: it is offered
 * the stage behind it that confirms orders.
 */
export function nextStages(
  live: readonly SalesStage[],
  from: SalesStage,
  moveAny: boolean,
  draft = false,
): SalesStage[] {
  const at = live.findIndex((stage) => stage.id === from.id);
  if (at < 0 || from.action === 'CANCEL') return [];
  const next: SalesStage[] = [];
  for (const stage of live.slice(at + 1)) {
    if (stage.action === 'CANCEL' || (isVatSale(from) && isVatSale(stage))) continue;
    if (next.length > 0 && !isVatSale(stage)) break;
    next.push(stage);
    if (!isVatSale(stage)) break;
  }
  if (draft && next.some(issuesStock)) {
    const confirming = live.slice(0, at).findLast(isConfirming);
    if (confirming && canMoveTo(live, from, confirming, moveAny)) return [confirming];
  }
  return next.filter((stage) => canMoveTo(live, from, stage, moveAny));
}

/** What a move needs to know of the order itself. */
export interface MovingOrder {
  status: OrderStatus;
  picks: readonly { status: PickStatus; warehouseName: string }[];
}

/**
 * The warehouses still preparing an order whose goods would leave on that stage: the server refuses
 * it until all of them are done. Null when nothing holds the order.
 */
export function unfinishedFor(stage: StepStage, order: MovingOrder): string[] | null {
  if (!issuesStock(stage) || order.status === 'PACKED' || SOLD_STATUSES.includes(order.status)) {
    return null;
  }
  return order.picks.filter((part) => part.status !== 'DONE').map((part) => part.warehouseName);
}

/** Whether an order that comes to stand on the stage is confirmed there or was on the way to it. */
const passesConfirming = (live: readonly SalesStage[], to: SalesStage) =>
  live.slice(0, live.findIndex((stage) => stage.id === to.id) + 1).some(isConfirming);

/**
 * Whether a move may be taken back with one press («Буцаах»): it changed nothing but the card's
 * place (a stage without an action, or the start of picking), the user may move it back, and going
 * back would not open what a warehouse has already confirmed (a move back into a picking or
 * checking stage does, owner 2026-12-08). A draft taken past the stage that confirms orders was
 * priced and reserved on the way (ADR-0129 amended 2026-12-26): that is not taken back. `order` is
 * the order before the move.
 */
export function canTakeBack(
  live: readonly SalesStage[],
  from: SalesStage,
  to: SalesStage,
  moveAny: boolean,
  order: MovingOrder,
): boolean {
  if (to.action !== 'NONE' && to.action !== 'PICK') return false;
  if (from.action === 'CANCEL' || !canMoveTo(live, to, from, moveAny)) return false;
  if (order.status === 'DRAFT' && passesConfirming(live, to)) return false;
  const reopens =
    (from.action === 'PICK' || from.action === 'CONFIRM') &&
    order.picks.some((part) => part.status === 'DONE') &&
    !SOLD_STATUSES.includes(order.status);
  return !reopens;
}
