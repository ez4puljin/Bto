import { describe, expect, it } from 'vitest';
import { applyVoiceCounts, nextUncounted, VOICE_LINES, voiceLines } from './pick-voice';

const line = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  productName: `Бараа ${id}`,
  qtyBase: '12',
  qtyPicked: null,
  baseUnitName: 'ш',
  productUnitId: 100 + id,
  unitName: 'хайрцаг',
  factorSnapshot: '6',
  ...extra,
});

describe('voice picking on a part', () => {
  const lines = [line(1), line(2), line(3, { factorSnapshot: '1', unitName: 'ш' })];

  it('offers the base unit and the pack', () => {
    const [first, , third] = voiceLines(lines, {});
    expect(first?.units.map((unit) => unit.id)).toEqual([0, 101]);
    expect(third?.units.map((unit) => unit.id)).toEqual([0]);
  });

  it('sends the lines around the current one of a part longer than a command takes', () => {
    const many = Array.from({ length: 700 }, (_, index) => line(index + 1));
    const ids = (current: number | null) => voiceLines(many, {}, current).map((entry) => entry.id);
    expect(ids(null)).toHaveLength(VOICE_LINES);
    expect(ids(null)[0]).toBe(1);
    expect(ids(400)).toHaveLength(VOICE_LINES);
    expect(ids(400)).toContain(400);
    expect(ids(400)).toContain(401);
    expect(ids(700)).toHaveLength(VOICE_LINES);
    expect(ids(700).at(-1)).toBe(700);
  });

  it('turns an answer into counts in base units', () => {
    const counts = applyVoiceCounts(lines, {}, [
      { lineId: 1, result: 'FULL', qty: null, unitId: null },
      { lineId: 2, result: 'QTY', qty: '2', unitId: 102 },
      { lineId: 3, result: 'OUT', qty: null, unitId: null },
      { lineId: 9, result: 'FULL', qty: null, unitId: null },
    ]);
    expect(counts).toEqual({ 1: '12', 2: '12', 3: '0' });
  });

  it('reads the next uncounted line, wrapping round', () => {
    expect(nextUncounted(lines, { 2: '1' }, 1)?.id).toBe(3);
    expect(nextUncounted(lines, { 3: '1' }, 2)?.id).toBe(1);
    expect(nextUncounted(lines, { 1: '1', 2: '1', 3: '0' }, 3)).toBeNull();
    expect(nextUncounted(lines, {}, null)?.id).toBe(1);
  });
});
