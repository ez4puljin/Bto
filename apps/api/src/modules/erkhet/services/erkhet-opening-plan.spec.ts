import { Decimal } from '@tugeel/shared/money';
import type { TieOutBalance, TieOutFacts } from '../../finance';
import { planOpeningTieOut, tieOutPartyCodes } from './erkhet-opening-plan';

// Synthetic rows only.

const account = (code: string, control: string): [string, unknown] => [
  code,
  { code, name: `account ${code}`, control, status: 'ACTIVE' as const },
];

const facts = (balances: Partial<TieOutBalance>[]): TieOutFacts =>
  ({
    accounts: new Map([
      account('100101', 'MONEY'),
      account('120101', 'RECEIVABLE'),
      account('150101', 'NONE'),
      account('310101', 'PAYABLE'),
      account('310104', 'PAYABLE'),
      account('390101', 'NONE'),
      account('390102', 'NONE'),
      account('510101', 'NONE'),
    ]),
    moneyAccounts: new Map([['C1', { accountCode: '100101', status: 'ACTIVE' }]]),
    inventoryAccountCode: '150101',
    openingStockAccountCode: '390101',
    liveOpening: null,
    balances: balances.map((row) => ({
      accountCode: '510101',
      partyKind: null,
      partyCode: null,
      balance: new Decimal(0),
      ...row,
    })),
  }) as unknown as TieOutFacts;

const plan = (input: {
  accounts: { code: string; balance: string }[];
  parties?: { account: string; partyCode: string; balance: string }[];
  balances?: Partial<TieOutBalance>[];
}) =>
  planOpeningTieOut({
    accounts: input.accounts.map((row) => ({ ...row, name: `E ${row.code}` })),
    parties: (input.parties ?? []).map((row) => ({ ...row, partyName: `P ${row.partyCode}` })),
    facts: facts(input.balances ?? []),
    clearingAccountCode: '390102',
    otherCompanyCodes: ['310104'],
    customerIds: new Map([
      ['11', 1],
      ['12', 2],
    ]),
    supplierIds: new Map([['21', 7]]),
  });

describe('planOpeningTieOut', () => {
  it('posts nothing when Bto holds what Erkhet holds', () => {
    const result = plan({
      accounts: [
        { code: '100101', balance: '500.00' },
        { code: '120101', balance: '300.00' },
      ],
      parties: [{ account: '120101', partyCode: '11', balance: '300.00' }],
      balances: [
        { accountCode: '100101', balance: new Decimal('500') },
        {
          accountCode: '120101',
          partyKind: 'CUSTOMER',
          partyCode: '11',
          balance: new Decimal('300'),
        },
      ],
    });
    expect(result.lines).toEqual([]);
    // The agreed balances are listed for the page, both sides shown, never posted.
    expect(result.diffs).toEqual([
      expect.objectContaining({
        account: '100101',
        erkhet: '500.00',
        bto: '500.00',
        state: 'AGREED',
      }),
      expect.objectContaining({ account: '120101', partyCode: '11', state: 'AGREED' }),
    ]);
    expect(result.agreed).toBe(result.compared);
  });

  it('corrects a total account by the difference, naming the money account', () => {
    const result = plan({
      accounts: [{ code: '100101', balance: '450.00' }],
      balances: [{ accountCode: '100101', balance: new Decimal('500') }],
    });
    expect(result.lines).toEqual([
      expect.objectContaining({
        accountCode: '100101',
        side: 'CREDIT',
        amount: '50.00',
        moneyAccountCode: 'C1',
      }),
    ]);
    expect(result.diffs[0]).toMatchObject({ erkhet: '450.00', bto: '500.00', state: 'FOUND' });
  });

  it('corrects per party: a changed party, a new party, a party Erkhet no longer has', () => {
    const result = plan({
      accounts: [{ code: '120101', balance: '250.00' }],
      parties: [
        { account: '120101', partyCode: '11', balance: '200.00' },
        { account: '120101', partyCode: '12', balance: '50.00' },
      ],
      balances: [
        {
          accountCode: '120101',
          partyKind: 'CUSTOMER',
          partyCode: '11',
          balance: new Decimal('300'),
        },
        {
          accountCode: '120101',
          partyKind: 'CUSTOMER',
          partyCode: '13',
          balance: new Decimal('10'),
        },
      ],
    });
    expect(result.lines).toEqual([
      expect.objectContaining({ customerId: 1, side: 'CREDIT', amount: '100.00' }),
      expect.objectContaining({ customerId: 2, side: 'DEBIT', amount: '50.00' }),
    ]);
    // Only the differing parties are corrected; none is AGREED here.
    expect(result.diffs.some((diff) => diff.state === 'AGREED')).toBe(false);
    // 13 is not a customer the map knows: shown, never posted.
    expect(result.diffs.find((diff) => diff.partyCode === '13')?.state).toBe('NO_PARTY');
  });

  it("gives the cents Erkhet's parties miss of its account to the largest party", () => {
    const result = plan({
      accounts: [{ code: '310101', balance: '-100.02' }],
      parties: [{ account: '310101', partyCode: '21', balance: '-100.00' }],
      balances: [
        {
          accountCode: '310101',
          partyKind: 'SUPPLIER',
          partyCode: '21',
          balance: new Decimal('-100.02'),
        },
      ],
    });
    expect(result.lines).toEqual([]);
  });

  it("leaves another company's account alone: not compared, not listed, not posted", () => {
    const result = plan({
      accounts: [{ code: '310104', balance: '-900.00' }],
      parties: [{ account: '310104', partyCode: '21', balance: '-900.00' }],
      balances: [
        {
          accountCode: '310104',
          partyKind: 'SUPPLIER',
          partyCode: '21',
          balance: new Decimal('-700'),
        },
      ],
    });
    expect(result).toMatchObject({ compared: 0, lines: [], diffs: [] });
  });

  it('skips the inventory, opening offset and clearing accounts; counts accounts Bto lacks', () => {
    const result = plan({
      accounts: [
        { code: '150101', balance: '999.00' },
        { code: '390101', balance: '-5.00' },
        { code: '390102', balance: '7.00' },
        { code: '777777', balance: '12.00' },
      ],
    });
    expect(result.lines).toEqual([]);
    expect(result.diffs).toEqual([
      expect.objectContaining({ account: '777777', state: 'NO_ACCOUNT' }),
    ]);
    expect(result.erkhetImbalance).toBe('1013.00');
  });
});

describe('tieOutPartyCodes', () => {
  it("names Erkhet's parties and the ones only Bto holds, by the account's control", () => {
    const codes = tieOutPartyCodes(
      [
        { account: '120101', partyCode: '11' },
        { account: '310101', partyCode: '21' },
      ],
      facts([
        // Settled to zero in Erkhet since: no longer in its report.
        { accountCode: '120101', partyKind: 'CUSTOMER', partyCode: '20316' },
        { accountCode: '310101', partyKind: 'SUPPLIER', partyCode: '21' },
        { accountCode: '510101' },
      ]),
    );
    expect(codes).toEqual({ customers: ['11', '20316'], suppliers: ['21'] });
  });
});
