import type { VoiceCount, VoiceLineOption } from '../api/voice';
import { type Counts, keypadUnitsOfPickLine, toBaseQty } from '../picking/sections';
import type { PickLine } from '../picking/types';
import { formatQty } from '../format/format';

// The pure side of voice picking on a part (ADR-0380): what the screen tells the model, the counts
// an answer gives, and which line the phone reads next. Tested without the screen.

type Line = Pick<
  PickLine,
  | 'id'
  | 'productName'
  | 'qtyBase'
  | 'qtyPicked'
  | 'baseUnitName'
  | 'productUnitId'
  | 'unitName'
  | 'factorSnapshot'
>;

/** A line's count: typed on the phone, else confirmed before; null while uncounted. */
export function countOf(line: Line & { qtyPickedBefore?: string | null }, counts: Counts) {
  return counts[line.id] ?? line.qtyPicked ?? line.qtyPickedBefore ?? null;
}

/** The lines a spoken command takes at once (`SalesVoiceUnderstandDto.lines` on the server). */
export const VOICE_LINES = 300;

/** Of a longer part, the lines around the one being picked, so the voice still knows it. */
function near(lines: readonly Line[], currentId: number | null): readonly Line[] {
  if (lines.length <= VOICE_LINES) return lines;
  const at = Math.max(
    0,
    lines.findIndex((line) => line.id === currentId),
  );
  const from = Math.max(0, Math.min(at - VOICE_LINES / 2, lines.length - VOICE_LINES));
  return lines.slice(from, from + VOICE_LINES);
}

/** The lines as the model reads them: name, ordered, the units a number may be in, the count. */
export function voiceLines(
  lines: readonly Line[],
  counts: Counts,
  currentId: number | null = null,
): VoiceLineOption[] {
  return near(lines, currentId).map((line) => ({
    id: line.id,
    name: line.productName.slice(0, 250),
    ordered: `${formatQty(line.qtyBase)} ${line.baseUnitName}`.slice(0, 80),
    units: keypadUnitsOfPickLine(line, null).map((unit) => ({
      id: unit.id,
      name: unit.uomName.slice(0, 40),
      factor: unit.factorToBase,
    })),
    counted: countOf(line, counts),
  }));
}

/** The counts after an answer: FULL is the ordered quantity, OUT 0, QTY in the unit said. */
export function applyVoiceCounts(
  lines: readonly Line[],
  counts: Counts,
  said: readonly VoiceCount[],
): Counts {
  const next: Record<number, string> = { ...counts };
  for (const entry of said) {
    const line = lines.find((candidate) => candidate.id === entry.lineId);
    if (!line) continue;
    if (entry.result === 'FULL') next[line.id] = line.qtyBase;
    else if (entry.result === 'OUT') next[line.id] = '0';
    else if (entry.qty !== null) {
      const units = keypadUnitsOfPickLine(line, null);
      next[line.id] = toBaseQty(entry.qty, entry.unitId ?? 0, units);
    }
  }
  return next;
}

/** The first uncounted line after `afterId` (wrapping round), or null when all are counted. */
export function nextUncounted<T extends Line>(
  lines: readonly T[],
  counts: Counts,
  afterId: number | null,
): T | null {
  if (lines.length === 0) return null;
  const start = afterId === null ? -1 : lines.findIndex((line) => line.id === afterId);
  for (let step = 1; step <= lines.length; step += 1) {
    const line = lines[(start + step + lines.length) % lines.length];
    if (line && countOf(line, counts) === null) return line;
  }
  return null;
}
