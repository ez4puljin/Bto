import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHttpApp } from '../harness/apps';
import type { ProductJson } from '../harness/catalog';
import { financeApi, type PaymentJson } from '../harness/finance';
import { expectReconciled } from '../harness/inventory';
import { partnersApi } from '../harness/partners';
import {
  posActors,
  posApi,
  posStore,
  saleDoc,
  saleEvent,
  type ShiftJson,
  shiftCloseEvent,
} from '../harness/pos';

/**
 * ADR-0300: the owner's chart puts the till's cash and card on receivable accounts (120104 /
 * 120105, kept by party). A shift's close then posts through the intake with the store's till
 * party on those lines, and the accountant's hand-over takes the cash off the same party. Without
 * the party the close is refused, never posted without one. Synthetic data only; the roles go back
 * at the end for the other tests of this worker's database.
 */
describe('pos till party (ADR-0300)', () => {
  let app: NestExpressApplication;
  let actors: Awaited<ReturnType<typeof posActors>>;
  let store: Awaited<ReturnType<typeof posStore>>;
  let cola: ProductJson;
  let restore: () => Promise<void>;
  let cashCode: string;
  let cardCode: string;

  beforeAll(async () => {
    app = await createHttpApp();
    actors = await posActors(app);
    store = await posStore(app, actors.admin, 'TP');
    cola = await store.product('9401', 'Кола', '1000', '20');
    const finance = financeApi(app, actors.admin);
    const posCash = await finance.account('100102');
    const card = await finance.account('120301');
    const account = async (code: string, name: string) =>
      (
        await finance
          .createAccount({ code, name, kind: 'ASSET', journal: 'RECEIVABLE_PAYABLE' })
          .expect(201)
      ).body as { id: number; code: string };
    const cashier = await account('120194', 'Кассир бэлэн борлуулалт (тест)');
    const pos = await account('120195', 'Кассир посын борлуулалт (тест)');
    cashCode = cashier.code;
    cardCode = pos.code;
    await finance.setRole(posCash.id, null).expect(200);
    await finance.setRole(cashier.id, 'POS_CASH').expect(200);
    await finance.setRole(card.id, null).expect(200);
    await finance.setRole(pos.id, 'CARD_CLEARING').expect(200);
    restore = async () => {
      await finance.setRole(cashier.id, null).expect(200);
      await finance.setRole(posCash.id, 'POS_CASH').expect(200);
      await finance.setRole(pos.id, null).expect(200);
      await finance.setRole(card.id, 'CARD_CLEARING').expect(200);
      await store.pos.setSettings({ tillPartyCustomerId: null }).expect(200);
    };
  });
  afterAll(async () => {
    await restore();
    await expectReconciled(app);
    await app.close();
  });

  /** A shift with 2 600 in cash and 2 600 on a card, on a float of 50 000. */
  const sellingShift = async () => {
    const { clientId, shift } = await store.openShift('50000');
    const sale = (kind: 'CASH' | 'CARD') =>
      saleDoc(
        [{ product: cola, qty: '2' }],
        {
          tillCode: store.till.code,
          shiftClientId: clientId,
          cashierUserId: store.cashierId,
          number: store.nextNumber(),
          tenders: [
            kind === 'CASH'
              ? { kind, amount: '2600.00', tendered: '3000' }
              : { kind, amount: '2600.00' },
          ],
        },
        store.retailPrice,
      );
    const outcomes = await store.replay([saleEvent(sale('CASH')), saleEvent(sale('CARD'))]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['APPLIED', 'APPLIED']);
    return { clientId, shift };
  };

  it('refuses a close on the party accounts until the store names its till party', async () => {
    const { clientId, shift } = await sellingShift();
    const [refused] = await store.replay([
      shiftCloseEvent({ shiftClientId: clientId, countedCash: '52600', floatKept: '50000' }),
    ]);
    expect(refused).toMatchObject({ status: 'REJECTED', code: 'POS_TILL_PARTY_MISSING' });
    expect((await store.pos.shift(shift.id)).status).toBe('OPEN');
    // The till party named, the same close is taken.
    const party = await partnersApi(app, actors.admin).customer({
      name: 'Хаалт хийх харилцагч (тест)',
    });
    await store.pos.setSettings({ tillPartyCustomerId: 999_999_999 }).expect(422);
    const saved = (await store.pos.setSettings({ tillPartyCustomerId: party.id }).expect(200))
      .body as { tillPartyCustomerId: number | null; tillPartyCustomerName: string | null };
    expect(saved).toMatchObject({
      tillPartyCustomerId: party.id,
      tillPartyCustomerName: 'Хаалт хийх харилцагч (тест)',
    });
    const [closed] = await store.replay([
      shiftCloseEvent({ shiftClientId: clientId, countedCash: '52600', floatKept: '50000' }),
    ]);
    expect(closed).toMatchObject({ status: 'APPLIED', number: shift.number });
    const detail = await store.pos.shift(shift.id);
    expect(detail).toMatchObject({ status: 'CLOSED', variance: '0.00' });
    expect(detail.journalNumber).toMatch(/^Ж-/);
    const finance = financeApi(app, actors.accountant);
    const entry = await finance.journalGet(detail.journalEntryId ?? 0);
    expect(entry).toMatchObject({
      source: 'AUTO_POS_SHIFT',
      sourceType: 'POS_SHIFT',
      sourceId: shift.id,
    });
    const byCode = Object.fromEntries(
      (entry.lines ?? []).map((line) => [line.accountCode, [line.debit, line.credit]]),
    );
    expect(byCode).toEqual({
      [cashCode]: ['2600.00', '0.00'],
      [cardCode]: ['2600.00', '0.00'],
      '510102': ['0.00', '4727.28'],
      '311004': ['0.00', '472.72'],
    });
    // Both party lines stand on the till party.
    const admin = financeApi(app, actors.admin);
    for (const code of [cashCode, cardCode]) {
      const account = await admin.account(code);
      expect(account.balance).toBe('2600.00');
      const parties = (
        await admin.http().get(`/api/v1/gl-accounts/${account.id}/parties`).set(admin.auth)
      ).body as { name: string }[];
      expect(parties.map((row) => row.name)).toEqual(['Хаалт хийх харилцагч (тест)']);
    }
    // The same close again is a duplicate.
    const [again] = await store.replay([
      shiftCloseEvent({ shiftClientId: clientId, countedCash: '52600', floatKept: '50000' }),
    ]);
    expect(again?.status).toBe('DUPLICATE');

    // The hand-over takes the cash off the till party's account.
    const cashBox = await admin.cashBox('TP-CASH');
    const handed = (
      await posApi(app, actors.accountant)
        .handover(shift.id, { moneyAccountId: cashBox.id })
        .expect(200)
    ).body as ShiftJson;
    expect(handed.status).toBe('HANDED_OVER');
    const voucher = (await finance.paymentGet(handed.handoverPaymentId ?? 0)) as PaymentJson & {
      glAccountCode: string | null;
    };
    expect(voucher).toMatchObject({ kind: 'OTHER_IN', amount: '2600.00', glAccountCode: cashCode });
    expect((await admin.account(cashCode)).balance).toBe('0.00');
  });
  it('a credit sale with a cash part: the cash on the till party, the rest on the customer', async () => {
    const { clientId } = await store.openShift('0', 2);
    const customer = await partnersApi(app, actors.admin).customer({ name: 'Зээлтэй дэлгүүр TP' });
    const number = store.nextNumber();
    const doc = {
      ...saleDoc(
        [{ product: cola, qty: '2' }],
        {
          tillCode: store.till.code,
          shiftClientId: clientId,
          cashierUserId: store.cashierId,
          number,
        },
        store.retailPrice,
      ),
      tenders: [
        { kind: 'CASH', amount: '1000.00', tendered: '1000' },
        { kind: 'CREDIT', amount: '1600.00', tendered: null },
      ],
      customerId: customer.id,
    };
    const [applied] = await store.replay([saleEvent(doc)]);
    expect(applied?.status).toBe('APPLIED');
    const row = (await store.pos.sales({ tillId: store.till.id })).data.find(
      (sale) => sale.number === number,
    );
    const sale = (await store.pos.sale(row?.id ?? 0)) as unknown as { invoiceId: number | null };
    const finance = financeApi(app, actors.admin);
    expect(await finance.invoice(sale.invoiceId ?? 0)).toMatchObject({
      total: '2600.00',
      openAmount: '1600.00',
    });
    expect((await finance.balance(customer.id)).balance).toBe('1600.00');
    expect((await finance.account(cashCode)).balance).toBe('1000.00');
  });
});
