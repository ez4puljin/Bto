import {
  isAutomaticKpiSource,
  KPI_EVALUATOR_KINDS,
  KPI_FREQUENCIES,
  KPI_RACE_LIMITS,
  KPI_SOURCES,
  PAYROLL_AMOUNT_PATTERN,
  PAYROLL_LIMITS,
  PAYROLL_PERCENT_PATTERN,
} from '@tugeel/shared/payroll';
import { z } from 'zod';
import type { PayrollPositionKpiItemRequest, PayrollPositionPay } from './payroll-api';

/*
 * Positions' KPI definitions as a file (ADR-0385): taken from one Bto and put into another (a second
 * branch, a new position like an old one). Evaluators go by name, positions are matched by name and
 * may be chosen by hand.
 */

const KIND = 'bto-position-kpis';

const itemSchema = z
  .object({
    name: z.string().trim().min(1).max(PAYROLL_LIMITS.maxName),
    source: z.enum(KPI_SOURCES),
    amount: z.string().regex(PAYROLL_AMOUNT_PATTERN),
    thresholdPercent: z.string().regex(PAYROLL_PERCENT_PATTERN).default('0'),
    evaluatorKind: z.enum(KPI_EVALUATOR_KINDS),
    evaluatorName: z.string().nullable().default(null),
    frequency: z.enum(KPI_FREQUENCIES),
    prizes: z
      .array(z.string().regex(PAYROLL_AMOUNT_PATTERN))
      .max(KPI_RACE_LIMITS.maxPrizes)
      .default([]),
    // Null in a file from before ADR-0392: the amount is typed after the import.
    unitCut: z.string().regex(PAYROLL_AMOUNT_PATTERN).nullable().default(null),
  })
  .refine((item) => (item.evaluatorKind === 'AUTO') === isAutomaticKpiSource(item.source))
  .refine((item) => item.source !== 'SALES_RACE' || item.prizes.length > 0);
const fileSchema = z.object({
  kind: z.literal(KIND),
  version: z.literal(1),
  positions: z
    .array(
      z.object({
        name: z.string().trim().min(1),
        baseSalary: z.string().regex(PAYROLL_AMOUNT_PATTERN),
        /** Absent in a file from before ADR-0391: the position keeps its own. */
        deductAttendance: z.boolean().optional(),
        /** Absent in a file from before ADR-0400: the position keeps its own. */
        monthlyRun: z.boolean().optional(),
        items: z.array(itemSchema),
      }),
    )
    .min(1),
});

export type PositionKpiFile = z.infer<typeof fileSchema>;
export type PositionKpiFilePosition = PositionKpiFile['positions'][number];

/** The file of the positions that have a definition. */
export function positionKpiFile(
  positions: readonly PayrollPositionPay[],
  names: ReadonlyMap<number, string>,
): PositionKpiFile {
  return {
    kind: KIND,
    version: 1,
    positions: positions
      .filter((position) => position.items.length > 0)
      .map((position) => ({
        name: position.name,
        baseSalary: position.baseSalary,
        deductAttendance: position.deductAttendance,
        monthlyRun: position.monthlyRun,
        items: position.items.map((item) => ({
          name: item.name,
          source: item.source,
          amount: item.amount,
          thresholdPercent: item.thresholdPercent,
          evaluatorKind: item.evaluatorKind,
          evaluatorName:
            item.evaluatorUserId === null ? null : (names.get(item.evaluatorUserId) ?? null),
          frequency: item.frequency,
          prizes: item.prizes,
          unitCut: item.unitCut,
        })),
      })),
  };
}

/** The file's content, or null when it is something else. */
export function readPositionKpiFile(text: string): PositionKpiFile | null {
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = fileSchema.safeParse(content);
  return parsed.success ? parsed.data : null;
}

const plain = (name: string): string => name.trim().toLocaleLowerCase('mn').replace(/\s+/g, ' ');

/** The position a file's entry goes to by its name; null when none is called that. */
export const positionNamed = (
  positions: readonly PayrollPositionPay[],
  name: string,
): PayrollPositionPay | null =>
  positions.find((position) => plain(position.name) === plain(name)) ?? null;

/**
 * A file's items as the position saves them: an item the position already has by name keeps its key,
 * so its scores and ratings stay with it. An evaluator nobody here is called becomes the direct
 * manager; their names come back in `unknown`.
 */
export function importedItems(
  from: PositionKpiFilePosition,
  to: PayrollPositionPay | null,
  people: readonly { userId: number; fullName: string; left: boolean }[],
): { items: PayrollPositionKpiItemRequest[]; unknown: string[] } {
  const keys = new Map((to?.items ?? []).map((item) => [plain(item.name), item.key]));
  const unknown: string[] = [];
  const items = from.items.map((item, index): PayrollPositionKpiItemRequest => {
    const key = keys.get(plain(item.name));
    keys.delete(plain(item.name));
    const person =
      item.evaluatorKind === 'USER'
        ? people.find((one) => !one.left && plain(one.fullName) === plain(item.evaluatorName ?? ''))
        : undefined;
    if (item.evaluatorKind === 'USER' && !person) unknown.push(item.evaluatorName ?? item.name);
    return {
      ...(key ? { key } : {}),
      name: item.name,
      source: item.source,
      amount: item.amount,
      sort: index + 1,
      thresholdPercent: item.thresholdPercent,
      evaluatorKind: item.evaluatorKind === 'USER' && !person ? 'MANAGER' : item.evaluatorKind,
      evaluatorUserId: person?.userId ?? null,
      frequency: item.frequency,
      prizes: item.prizes,
      unitCut: item.unitCut,
    };
  });
  return { items, unknown: [...new Set(unknown)] };
}
