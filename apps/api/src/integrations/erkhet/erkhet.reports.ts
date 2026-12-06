/**
 * Erkhet's two balance reports as their «Тайлан авах» buttons write them (ADR-0297): the trial
 * balance («Гүйлгээ баланс», by account) and the receivables and payables («Авлага өглөг», by
 * account and party). Each is an HTML table: a code, a name, then the opening, the turnover and the
 * closing balance, each as a debit and a credit cell. Erkhet writes a balance on the wrong side as a
 * negative number in the usual one. Pure functions: nothing here reaches Erkhet.
 */
import { ErkhetPageError, readAmount } from './erkhet.journal';

/** One account's closing balance: debit − credit, scale 2, signed. */
export interface ErkhetAccountBalance {
  code: string;
  name: string;
  balance: string;
}

/** One party's closing balance on one account: debit − credit, scale 2, signed. */
export interface ErkhetPartyBalance {
  account: string;
  partyCode: string;
  partyName: string;
  balance: string;
}

const ACCOUNT_CODE = /^\d{3,20}$/;
const PARTY_CODE = /^\d{1,20}$/;
/** Code, name and three pairs of amounts. */
const CELLS = 8;

const ENTITIES: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
  '&nbsp;': ' ',
};

function cellText(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:amp|lt|gt|quot|nbsp|#39|#x27);/g, (entity) => ENTITIES[entity] ?? entity)
    .replace(/\s+/g, ' ')
    .trim();
}

/** The cells of every row of the report's tables, in order. */
function tableRows(html: string): string[][] {
  const rows: string[][] = [];
  for (const row of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...(row[1] ?? '').matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((cell) =>
      cellText(cell[1] ?? ''),
    );
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

/** Cents of a signed amount, for sums that must be exact. */
function cents(amount: string): bigint {
  const negative = amount.startsWith('-');
  const [whole = '0', fraction = '00'] = amount.replace('-', '').split('.');
  const value = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
  return negative ? -value : value;
}

function fromCents(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const text = `${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
  return negative && abs !== 0n ? `-${text}` : text;
}

/** The closing balance of a data row: its last two cells, debit − credit. */
function closing(cells: readonly string[]): string {
  const debit = readAmount(cells[CELLS - 2] ?? '');
  const credit = readAmount(cells[CELLS - 1] ?? '');
  return fromCents(cents(debit) - cents(credit));
}

const amountsEmpty = (cells: readonly string[]): boolean =>
  cells.slice(2, CELLS).every((cell) => cell === '');

/**
 * The trial balance: every account row with its closing balance, zero ones included. A table
 * without a single account row is not the report.
 */
export function readTrialBalance(html: string): ErkhetAccountBalance[] {
  const accounts: ErkhetAccountBalance[] = [];
  const seen = new Set<string>();
  for (const cells of tableRows(html)) {
    if (cells.length !== CELLS) continue;
    const code = cells[0] ?? '';
    if (!ACCOUNT_CODE.test(code)) continue;
    if (seen.has(code)) throw new ErkhetPageError('the trial balance holds an account twice');
    seen.add(code);
    accounts.push({ code, name: cells[1] ?? '', balance: closing(cells) });
  }
  if (accounts.length === 0) throw new ErkhetPageError('the trial balance holds no account');
  return accounts;
}

/**
 * The receivables and payables: an account's heading row (its code and name, no amounts), then its
 * parties' rows. The total rows (no code) are skipped. A party that stands twice under one account
 * is two rows here; its balances are summed by whoever reads them. A party row before any heading is
 * not the report.
 */
export function readDebtReport(html: string): ErkhetPartyBalance[] {
  const parties: ErkhetPartyBalance[] = [];
  let account: string | null = null;
  for (const cells of tableRows(html)) {
    if (cells.length !== CELLS) continue;
    const code = cells[0] ?? '';
    if (code === '') continue;
    if (amountsEmpty(cells)) {
      if (!ACCOUNT_CODE.test(code)) continue;
      account = code;
      continue;
    }
    if (!PARTY_CODE.test(code)) continue;
    if (account === null) throw new ErkhetPageError('a party row stands before any account');
    parties.push({ account, partyCode: code, partyName: cells[1] ?? '', balance: closing(cells) });
  }
  return parties;
}

/** Sums of party balances per account, scale 2: to hold against the trial balance. */
export function partySums(parties: readonly ErkhetPartyBalance[]): Map<string, string> {
  const sums = new Map<string, bigint>();
  for (const party of parties) {
    sums.set(party.account, (sums.get(party.account) ?? 0n) + cents(party.balance));
  }
  return new Map([...sums].map(([account, sum]) => [account, fromCents(sum)]));
}
