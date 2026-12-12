import { PAGE_RULES } from '@/lib/print-format';
import { randomUuid } from '@/lib/uuid';

/**
 * The sheets a supermarket price label is printed on (ADR-0182): two sticker sheets of A4, a
 * thermal label roll, one label per page, and the 80 mm receipt roll of an Xprinter, the labels
 * one under another as the till prints them (owner 2026-12-12).
 */
export const LABEL_SHEETS = ['A4_24', 'A4_8', 'ROLL_58', 'ROLL_80'] as const;
export type LabelSheet = (typeof LABEL_SHEETS)[number];

export interface LabelSheetSpec {
  /** The CSS `@page` rule of the sheet. */
  page: string;
  /** One label, millimetres; a null height grows with the label (the receipt roll). */
  width: number;
  height: number | null;
  columns: number;
  /** Labels on one page. */
  perPage: number;
  /** The label's type size: every part of `PriceLabelCard` is sized from it. */
  fontPt: number;
  /** The blank kept round a label inside its cell (or between labels on the roll), millimetres. */
  inset: number;
}

export const LABEL_SHEET_SPECS: Record<LabelSheet, LabelSheetSpec> = {
  A4_24: {
    page: '@page { size: A4; margin: 0; }',
    width: 70,
    height: 37,
    columns: 3,
    perPage: 24,
    fontPt: 10,
    inset: 1.5,
  },
  A4_8: {
    page: '@page { size: A4; margin: 0; }',
    width: 105,
    height: 74,
    columns: 2,
    perPage: 8,
    fontPt: 20,
    inset: 3,
  },
  ROLL_58: {
    page: '@page { size: 58mm 40mm; margin: 0; }',
    width: 58,
    height: 40,
    columns: 1,
    perPage: 1,
    fontPt: 10.5,
    inset: 1.5,
  },
  // The Xprinter's 80 mm roll prints 72 mm: the till's own label at the till's own size, one under
  // another on one strip, black only (the driver dots any grey).
  ROLL_80: {
    page: PAGE_RULES.MM80,
    width: 72,
    height: null,
    columns: 1,
    perPage: Number.POSITIVE_INFINITY,
    fontPt: 12,
    inset: 2,
  },
};

const SHEET_KEY = 'bto.priceLabels.sheet';
const TILL_KEY = 'bto.priceLabels.till';
const SET_PREFIX = 'bto.priceLabels.set.';
/** Hand-overs older than a day are swept when a new one is written. */
const SET_AGE_MS = 24 * 60 * 60 * 1000;

export function parseLabelSheet(value: string | null): LabelSheet | null {
  return LABEL_SHEETS.find((sheet) => sheet === value) ?? null;
}

export function savedLabelSheet(): LabelSheet {
  try {
    return parseLabelSheet(window.localStorage.getItem(SHEET_KEY)) ?? 'A4_24';
  } catch {
    return 'A4_24';
  }
}

export function saveLabelSheet(sheet: LabelSheet): void {
  try {
    window.localStorage.setItem(SHEET_KEY, sheet);
  } catch {
    // A browser without storage prints with the default sheet.
  }
}

/** The till whose prices this computer printed labels at last; null before the first choice. */
export function savedLabelTill(): number | null {
  try {
    const id = Number.parseInt(window.localStorage.getItem(TILL_KEY) ?? '', 10);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

export function saveLabelTill(id: number): void {
  if (!Number.isSafeInteger(id) || id <= 0) return;
  try {
    window.localStorage.setItem(TILL_KEY, String(id));
  } catch {
    // A browser without storage asks for its till each time.
  }
}

/** `?ids=1,2,3`: a short list in the address itself. */
export function parseLabelIds(value: string | null): number[] {
  if (!value) return [];
  const ids = value
    .split(',')
    .map((part) => Number.parseInt(part, 10))
    .filter((id) => Number.isSafeInteger(id) && id > 0);
  return [...new Set(ids)];
}

/** Above this many products the list goes through the browser's storage, not the address. */
const IN_ADDRESS = 150;

/**
 * The address of the label page for these products. A long list is kept in the browser's storage
 * under a one-time name, because an address cannot carry thousands of ids.
 */
export function labelsHref(ids: readonly number[], now: number = Date.now()): string {
  if (ids.length <= IN_ADDRESS) return `/pricing/labels/print?ids=${ids.join(',')}`;
  const name = randomUuid();
  try {
    for (let index = window.localStorage.length - 1; index >= 0; index -= 1) {
      const key = window.localStorage.key(index);
      if (!key?.startsWith(SET_PREFIX)) continue;
      const at = Number.parseInt(window.localStorage.getItem(key)?.split('|')[0] ?? '', 10);
      if (!Number.isFinite(at) || now - at > SET_AGE_MS) window.localStorage.removeItem(key);
    }
    window.localStorage.setItem(SET_PREFIX + name, `${now}|${ids.join(',')}`);
  } catch {
    return `/pricing/labels/print?ids=${ids.slice(0, IN_ADDRESS).join(',')}`;
  }
  return `/pricing/labels/print?set=${name}`;
}

export function storedLabelIds(name: string | null): number[] {
  if (!name) return [];
  try {
    return parseLabelIds(window.localStorage.getItem(SET_PREFIX + name)?.split('|')[1] ?? null);
  } catch {
    return [];
  }
}

/** Labels cut into pages of the sheet. */
export function labelPages<T>(labels: readonly T[], perPage: number): T[][] {
  const pages: T[][] = [];
  for (let at = 0; at < labels.length; at += perPage) pages.push(labels.slice(at, at + perPage));
  return pages;
}
