import { describe, expect, it } from 'vitest';
import { asksOrganization, nextStages, type StageLike } from './next-stages';

const stage = (id: number, extra: Partial<StageLike> = {}): StageLike => ({
  id,
  name: `S${id}`,
  position: id,
  action: 'NONE',
  ebarimt: false,
  archivedAt: null,
  canMove: true,
  ...extra,
});

const ids = (stages: StageLike[]) => stages.map((one) => one.id);

describe('nextStages', () => {
  it('is the stage right after, never a cancel stage nor one back', () => {
    const stages = [stage(1), stage(2), stage(3), stage(9, { action: 'CANCEL' })];
    expect(ids(nextStages(stages, 1))).toEqual([2]);
    expect(ids(nextStages(stages, 3))).toEqual([]);
  });

  it('skips archived stages and keeps the order by position', () => {
    const stages = [stage(3), stage(1), stage(2, { archivedAt: '2026-12-01T00:00:00Z' })];
    expect(ids(nextStages(stages, 1))).toEqual([3]);
  });

  it('offers both VAT stages side by side, and steps over the other one (ADR-0302)', () => {
    const vat = { action: 'SALE' as const, ebarimt: true };
    const stages = [
      stage(1),
      stage(2, { ...vat, ebarimtBuyer: 'ORGANIZATION' }),
      stage(3, { ...vat, ebarimtBuyer: 'CITIZEN' }),
      stage(4),
    ];
    expect(ids(nextStages(stages, 1))).toEqual([2, 3]);
    expect(ids(nextStages(stages, 2))).toEqual([4]);
    expect(ids(nextStages(stages, 3))).toEqual([4]);
    expect(asksOrganization(stages[1]!)).toBe(true);
    expect(asksOrganization(stages[2]!)).toBe(false);
  });

  it('offers nothing the position may not move cards into', () => {
    const stages = [stage(1), stage(2, { canMove: false }), stage(3)];
    expect(ids(nextStages(stages, 1))).toEqual([]);
  });
});
