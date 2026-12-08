/**
 * Mongolian taxpayer identifiers of customers and suppliers (SPEC §4, §6.10, ADR-0017): the
 * registration number (регистр), the TIN (ТТД) and a citizen's e-Barimt consumer number. The
 * database checks only the formats receipts rely on; the kind-specific rules live here so the API,
 * the web forms and the Excel import preview apply the same ones (ADR-0015 #2).
 */
export const CUSTOMER_KINDS = ['COMPANY', 'INDIVIDUAL'] as const;
export type CustomerKind = (typeof CUSTOMER_KINDS)[number];

/** Stored TIN: 11 digits for a company, 12–14 for a citizen (PosAPI `customerTin`). */
export const TIN_PATTERN = /^[0-9]{11,14}$/;
/** A citizen's e-Barimt consumer number (`consumerNo`): 8 digits. */
export const CONSUMER_NO_PATTERN = /^[0-9]{8}$/;
export const REG_NO_MAX_LENGTH = 20;

const COMPANY_REG_NO = /^[0-9]{7}$/;
const CITIZEN_REG_NO = /^[А-ЯЁӨҮ]{2}[0-9]{8}$/;

/** Upper-case Latin letters typed for their Cyrillic look-alikes (citizen IDs use Cyrillic). */
const LOOK_ALIKES: Readonly<Record<string, string>> = {
  A: 'А',
  B: 'В',
  C: 'С',
  E: 'Е',
  H: 'Н',
  K: 'К',
  M: 'М',
  O: 'О',
  P: 'Р',
  T: 'Т',
  X: 'Х',
  Y: 'У',
};

/**
 * A registration number as stored: NFKC, spaces removed, upper case, Latin look-alikes as Cyrillic.
 * It stays free text otherwise (SPEC §5.3): a company number is 7 digits, a citizen's 2 Cyrillic
 * letters and 8 digits, but older or foreign numbers exist.
 */
export function normalizeRegNo(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .toUpperCase()
    .replace(/[ABCEHKMOPTXY]/g, (letter) => LOOK_ALIKES[letter] ?? letter);
}

/** Which kind of customer a registration number looks like, or null when it fits neither. */
export function regNoShape(value: string): CustomerKind | null {
  const regNo = normalizeRegNo(value);
  if (COMPANY_REG_NO.test(regNo)) return 'COMPANY';
  if (CITIZEN_REG_NO.test(regNo)) return 'INDIVIDUAL';
  return null;
}

/** A TIN or consumer number as typed: spaces and dashes removed. */
export function cleanTaxNumber(value: string): string {
  return value.replace(/[\s-]+/g, '');
}

/** Whether a TIN fits a customer of this kind: 11 digits for a company, 12–14 for a citizen. */
export function isTinFor(kind: CustomerKind, tin: string): boolean {
  if (!TIN_PATTERN.test(tin)) return false;
  return kind === 'COMPANY' ? tin.length === 11 : tin.length >= 12;
}

export function isConsumerNo(value: string): boolean {
  return CONSUMER_NO_PATTERN.test(value);
}

/** A buyer of a VAT receipt as the tax office's public lookup names it. */
export interface FoundTaxpayer {
  tin: string;
  name: string;
  vatPayer: boolean;
}

/**
 * The outcome of `findTaxpayer`: the taxpayer, or why not — a number of no known shape
 * (`INVALID`) or one the tax office does not know (`NOT_FOUND`), with the number as cleaned.
 */
export type TaxpayerLookup =
  | { ok: true; taxpayer: FoundTaxpayer }
  | { ok: false; reason: 'INVALID' | 'NOT_FOUND'; no: string };

/**
 * Finds a buyer on the tax office's public lookup (`https://api.ebarimt.mn`, ADR-0065 #8): a
 * 7-digit company registration number or a citizen's (2 Cyrillic letters and 8 digits, owner
 * 2026-12-08) is turned into the TIN (`getTinInfo`) first, then the name comes from `getInfo`.
 * `get` fetches a path and answers the reply's `data` (null when it found nothing); it throws when
 * the lookup cannot be reached. Shared by the store edge (the till) and the centre (the boards).
 */
export async function findTaxpayer(
  input: string,
  get: (path: string) => Promise<unknown>,
): Promise<TaxpayerLookup> {
  const digits = cleanTaxNumber(input);
  const regNo = normalizeRegNo(input);
  const shape = regNoShape(regNo);
  const number = TIN_PATTERN.test(digits) ? digits : shape ? regNo : null;
  if (!number) return { ok: false, reason: 'INVALID', no: input.trim() };
  let tin = number;
  if (!TIN_PATTERN.test(number)) {
    const found = await get(`/api/info/check/getTinInfo?regNo=${encodeURIComponent(number)}`);
    tin = typeof found === 'number' || typeof found === 'string' ? String(found) : '';
    if (!TIN_PATTERN.test(tin)) return { ok: false, reason: 'NOT_FOUND', no: number };
  }
  const data = await get(`/api/info/check/getInfo?tin=${encodeURIComponent(tin)}`);
  const found = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
  const name = typeof found?.name === 'string' ? found.name.trim() : '';
  // A citizen found by the registration number may come back without a name: the number stands in.
  const shown = name || (shape === 'INDIVIDUAL' && number === regNo ? regNo : '');
  if (!shown || (found?.found === false && !name)) {
    return { ok: false, reason: 'NOT_FOUND', no: number };
  }
  return { ok: true, taxpayer: { tin, name: shown, vatPayer: found?.vatPayer === true } };
}
