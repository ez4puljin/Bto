import { ERKHET_OPENING_LIMITS, type ErkhetOpeningDiffState } from '@tugeel/shared/erkhet';
import type { FinAccountControl } from '../../../finance-core';
import type { ErkhetAccountBalance, ErkhetPartyBalance } from '../../../integrations/erkhet';
import {
  CUSTOMER_CONTROLS,
  type OpeningLine,
  SUPPLIER_CONTROLS,
  type TieOutFacts,
} from '../../finance';
import type { ErkhetOpeningDiff } from '../schema';

/**
 * The opening tie-out's plan (ADR-0297), a pure function: Erkhet's closing balances of the day
 * against Bto's books of the same day.
 *
 * - Bto's side is what its OPENING documents hold (ADR-0435): a document of Bto's own dated on or
 *   before the day is Bto's, not Erkhet's, and is never cancelled here.
 * - An account of Erkhet's that Bto's chart lacks is counted (`NO_ACCOUNT`) and never posted: the
 *   owner «Bto-д байхгүй дансны үлдэгдэл оруулах шаардлагагүй».
 * - The inventory account follows Bto's stock (owner «150101 хамаагүй ээ»), the opening offset
 *   account and the Erkhet copies' clearing account take what the corrections move: none of the
 *   three is compared.
 * - Another company's account (ADR-0423: 310104, Kharkhorin's payable) is not compared either: what
 *   Bto's opening put on it stays as it is, and nothing more comes in from Erkhet.
 * - A receivable or payable account (its control names a customer or a supplier) is compared per
 *   party: Erkhet's «Авлага өглөг» against Bto's party balances. The cents by which Erkhet's parties
 *   miss its own trial balance go to the account's largest party, so the account agrees too. A
 *   party code Bto does not have (a customer on a receivable account, a supplier on a payable one)
 *   is `NO_PARTY`.
 * - Every other account is compared as a whole; a money account's correction names the account's
 *   money account.
 */
export interface OpeningPlanInput {
  accounts: readonly ErkhetAccountBalance[];
  parties: readonly ErkhetPartyBalance[];
  facts: TieOutFacts;
  /** The Erkhet copies' clearing account (ADR-0219), never compared. */
  clearingAccountCode: string;
  /** Another company's accounts (ADR-0423): neither compared nor corrected. */
  otherCompanyCodes: readonly string[];
  /** Customer and supplier ids by code, of the codes Erkhet's parties name. */
  customerIds: ReadonlyMap<string, number>;
  supplierIds: ReadonlyMap<string, number>;
}

export interface OpeningPlan {
  /** Balances held against Erkhet's (accounts as a whole and party balances). */
  compared: number;
  agreed: number;
  /** Every balance held against Erkhet's, the agreed ones too (`AGREED`), so the page can list both. */
  diffs: ErkhetOpeningDiff[];
  /** The correction: Erkhet − Bto of every postable difference. */
  lines: OpeningLine[];
  /** Erkhet's own trial balance, debit − credit: zero when it balances. */
  erkhetImbalance: string;
}

const cents = (amount: string): bigint => {
  const negative = amount.startsWith('-');
  const [whole = '0', fraction = '00'] = amount.replace('-', '').split('.');
  const value = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
  return negative ? -value : value;
};

const text = (value: bigint): string => {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const out = `${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
  return negative && abs !== 0n ? `-${out}` : out;
};

const abs = (value: bigint): bigint => (value < 0n ? -value : value);

export function planOpeningTieOut(input: OpeningPlanInput): OpeningPlan {
  const { facts } = input;
  const skipped = new Set(
    [
      facts.inventoryAccountCode,
      facts.openingStockAccountCode,
      input.clearingAccountCode,
      ...input.otherCompanyCodes,
    ].filter((code): code is string => code !== null),
  );
  const erkhet = new Map(input.accounts.map((row) => [row.code, row]));
  const partiesOf = new Map<string, ErkhetPartyBalance[]>();
  for (const party of input.parties) {
    const list = partiesOf.get(party.account) ?? [];
    list.push(party);
    partiesOf.set(party.account, list);
  }
  const btoTotal = new Map<string, bigint>();
  const btoParty = new Map<string, bigint>();
  for (const row of facts.balances) {
    const amount = cents(row.balance.toFixed(2));
    btoTotal.set(row.accountCode, (btoTotal.get(row.accountCode) ?? 0n) + amount);
    if (row.partyCode !== null) {
      const key = `${row.accountCode}/${row.partyKind}/${row.partyCode}`;
      btoParty.set(key, (btoParty.get(key) ?? 0n) + amount);
    }
  }
  const moneyAccountOf = new Map<string, string>();
  for (const [code, money] of facts.moneyAccounts) {
    if (money.status === 'ACTIVE' && !moneyAccountOf.has(money.accountCode)) {
      moneyAccountOf.set(money.accountCode, code);
    }
  }

  let compared = 0;
  let agreed = 0;
  const diffs: ErkhetOpeningDiff[] = [];
  const lines: OpeningLine[] = [];
  const diff = (
    account: string,
    accountName: string,
    party: { code: string; name: string } | null,
    erkhetAmount: bigint,
    btoAmount: bigint,
    state: ErkhetOpeningDiffState,
  ): void => {
    diffs.push({
      account,
      accountName,
      partyCode: party?.code ?? null,
      partyName: party?.name ?? null,
      erkhet: text(erkhetAmount),
      bto: text(btoAmount),
      state,
    });
  };
  const line = (
    account: string,
    amount: bigint,
    who: { customerId?: number; supplierId?: number; moneyAccountCode?: string },
  ): void => {
    lines.push({
      accountCode: account,
      side: amount > 0n ? 'DEBIT' : 'CREDIT',
      amount: text(abs(amount)),
      customerId: who.customerId ?? null,
      supplierId: who.supplierId ?? null,
      moneyAccountCode: who.moneyAccountCode ?? null,
      ref: null,
      refDate: null,
      dueDate: null,
      description: null,
    });
  };

  const codes = [...new Set([...erkhet.keys(), ...btoTotal.keys()])].sort();
  for (const code of codes) {
    if (skipped.has(code)) continue;
    const account = facts.accounts.get(code);
    const erkhetRow = erkhet.get(code);
    const erkhetAmount = erkhetRow ? cents(erkhetRow.balance) : 0n;
    const name = account?.name ?? erkhetRow?.name ?? code;
    if (!account) {
      compared += 1;
      if (erkhetAmount === 0n) agreed += 1;
      else diff(code, name, null, erkhetAmount, 0n, 'NO_ACCOUNT');
      continue;
    }
    const control: FinAccountControl = account.control;
    const customers = CUSTOMER_CONTROLS.has(control);
    const suppliers = SUPPLIER_CONTROLS.has(control);
    if (!customers && !suppliers) {
      compared += 1;
      const delta = erkhetAmount - (btoTotal.get(code) ?? 0n);
      if (delta === 0n) {
        agreed += 1;
        diff(code, name, null, erkhetAmount, erkhetAmount, 'AGREED');
        continue;
      }
      const moneyAccountCode = control === 'MONEY' ? moneyAccountOf.get(code) : undefined;
      if (control === 'MONEY' && moneyAccountCode === undefined) {
        diff(code, name, null, erkhetAmount, btoTotal.get(code) ?? 0n, 'NO_ACCOUNT');
        continue;
      }
      diff(code, name, null, erkhetAmount, btoTotal.get(code) ?? 0n, 'FOUND');
      line(code, delta, moneyAccountCode ? { moneyAccountCode } : {});
      continue;
    }

    // Per party. Erkhet's parties, the cents they miss of its own account given to the largest.
    const kind = customers ? 'CUSTOMER' : 'SUPPLIER';
    const ids = customers ? input.customerIds : input.supplierIds;
    const wanted = new Map<string, { name: string; amount: bigint }>();
    for (const party of partiesOf.get(code) ?? []) {
      const amount = cents(party.balance);
      const prior = wanted.get(party.partyCode);
      wanted.set(party.partyCode, {
        name: party.partyName,
        amount: (prior?.amount ?? 0n) + amount,
      });
    }
    const partySum = [...wanted.values()].reduce((sum, row) => sum + row.amount, 0n);
    const rest = erkhetAmount - partySum;
    if (rest !== 0n) {
      let largest: string | null = null;
      for (const [partyCode, row] of wanted) {
        const top = largest === null ? undefined : wanted.get(largest);
        if (top === undefined || abs(row.amount) > abs(top.amount)) largest = partyCode;
      }
      const top = largest === null ? undefined : wanted.get(largest);
      if (largest !== null && top !== undefined) top.amount += rest;
    }
    const held = new Set<string>();
    for (const row of facts.balances) {
      if (row.accountCode === code && row.partyKind === kind && row.partyCode !== null) {
        held.add(row.partyCode);
      }
    }
    const partyCodes = [...new Set([...wanted.keys(), ...held])].sort();
    for (const partyCode of partyCodes) {
      compared += 1;
      const target = wanted.get(partyCode)?.amount ?? 0n;
      const bto = btoParty.get(`${code}/${kind}/${partyCode}`) ?? 0n;
      const delta = target - bto;
      const party = { code: partyCode, name: wanted.get(partyCode)?.name ?? '' };
      if (delta === 0n) {
        agreed += 1;
        diff(code, name, party, target, bto, 'AGREED');
        continue;
      }
      const id = ids.get(partyCode);
      if (id === undefined) {
        diff(code, name, party, target, bto, 'NO_PARTY');
        continue;
      }
      diff(code, name, party, target, bto, 'FOUND');
      line(code, delta, customers ? { customerId: id } : { supplierId: id });
    }
    // Lines of the account with no party (or a party of the other kind) Bto holds: compared whole.
    const loose =
      (btoTotal.get(code) ?? 0n) -
      [...btoParty]
        .filter(([key]) => key.startsWith(`${code}/${kind}/`))
        .reduce((sum, [, amount]) => sum + amount, 0n);
    if (loose !== 0n) {
      compared += 1;
      diff(code, name, null, 0n, loose, 'NO_PARTY');
    }
    if (rest !== 0n && wanted.size === 0) {
      compared += 1;
      diff(code, name, null, erkhetAmount, 0n, 'NO_PARTY');
    }
  }

  const imbalance = input.accounts.reduce((sum, row) => sum + cents(row.balance), 0n);
  diffs.sort((a, b) => {
    const left = abs(cents(a.erkhet) - cents(a.bto));
    const right = abs(cents(b.erkhet) - cents(b.bto));
    return left === right ? 0 : left > right ? -1 : 1;
  });
  return { compared, agreed, diffs, lines, erkhetImbalance: text(imbalance) };
}

/**
 * The codes the plan needs a customer or supplier id for: Erkhet's parties and the ones only Bto
 * holds. A party Erkhet has settled to zero is not in its report at all (ADR-0435), and without its
 * id the plan would call it `NO_PARTY` and leave its balance standing.
 */
export function tieOutPartyCodes(
  parties: readonly Pick<ErkhetPartyBalance, 'account' | 'partyCode'>[],
  facts: Pick<TieOutFacts, 'accounts' | 'balances'>,
): { customers: string[]; suppliers: string[] } {
  const customers = new Set<string>();
  const suppliers = new Set<string>();
  const add = (account: string, code: string): void => {
    const control = facts.accounts.get(account)?.control;
    if (control === undefined) return;
    if (CUSTOMER_CONTROLS.has(control)) customers.add(code);
    else if (SUPPLIER_CONTROLS.has(control)) suppliers.add(code);
  };
  for (const party of parties) add(party.account, party.partyCode);
  for (const row of facts.balances) {
    if (row.partyCode !== null) add(row.accountCode, row.partyCode);
  }
  return { customers: [...customers], suppliers: [...suppliers] };
}

/** The diffs a run keeps for the page: the largest first, at most the limit. */
export function listedDiffs(diffs: readonly ErkhetOpeningDiff[]): {
  diffs: ErkhetOpeningDiff[];
  truncated: boolean;
} {
  return {
    diffs: diffs.slice(0, ERKHET_OPENING_LIMITS.maxListed),
    truncated: diffs.length > ERKHET_OPENING_LIMITS.maxListed,
  };
}
