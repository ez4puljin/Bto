// «Дараагийн шат» (owner 2026-12-10): the stages a card may step forward into from the phone,
// by the web board's rule (`canMoveTo` of apps/web/src/features/sales/stage-moves.ts, ADR-0129):
// one stage at a time among the pipeline's live stages, the VAT stages side by side being
// alternatives a card steps over (ADR-0302), and only a stage the person's position may move cards
// into. Only forward and never a cancel stage: the phone keeps the simple step; going back,
// cancelling and jumping stay on the web board. The server checks every move again.

export interface StageLike {
  id: number;
  name: string;
  position: number;
  action: 'NONE' | 'CONFIRM' | 'PICK' | 'SALE' | 'TRANSFER' | 'CANCEL';
  ebarimt: boolean;
  ebarimtBuyer?: 'CUSTOMER' | 'CITIZEN' | 'ORGANIZATION' | null;
  archivedAt: string | null;
  canMove: boolean;
  canView?: boolean;
}

const isVatStage = (stage: StageLike) => stage.action === 'SALE' && stage.ebarimt;

/** The live stages in their order. */
export function liveStages<T extends StageLike>(stages: readonly T[]): T[] {
  return stages
    .filter((stage) => stage.archivedAt === null)
    .sort((a, b) => a.position - b.position);
}

/** The stages right after `fromId` that the card may be moved into (two for side-by-side VAT stages). */
export function nextStages<T extends StageLike>(stages: readonly T[], fromId: number): T[] {
  const live = liveStages(stages);
  const fromIndex = live.findIndex((stage) => stage.id === fromId);
  if (fromIndex < 0) return [];
  const from = live[fromIndex]!;
  return live.filter((to, index) => {
    if (index <= fromIndex || to.action === 'CANCEL' || !to.canMove) return false;
    // ADR-0302: one VAT receipt per order; a card never goes from one VAT stage to the other.
    if (isVatStage(from) && isVatStage(to)) return false;
    // The server refuses passing a selling stage (SALE_STAGE_SKIPPED): never offer it. A VAT
    // stage stepped over beside the one the card goes to or comes from is no such pass.
    const besideVat = isVatStage(to) || isVatStage(from);
    const passed = live
      .slice(fromIndex + 1, index)
      .filter((stage) => !(besideVat && isVatStage(stage)));
    if (passed.some((stage) => stage.action === 'SALE' || stage.action === 'TRANSFER')) {
      return false;
    }
    const path = live.filter(
      (stage) => !isVatStage(stage) || stage.id === fromId || stage.id === to.id,
    );
    const a = path.findIndex((stage) => stage.id === fromId);
    const b = path.findIndex((stage) => stage.id === to.id);
    return b - a === 1;
  });
}

/** ADR-0302: a stage whose sale issues an organisation's VAT receipt asks for its register number. */
export const asksOrganization = (stage: StageLike) =>
  isVatStage(stage) && stage.ebarimtBuyer === 'ORGANIZATION';
