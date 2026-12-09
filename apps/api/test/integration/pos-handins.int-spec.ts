import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHttpApp } from '../harness/apps';
import type { ProductJson } from '../harness/catalog';
import { financeApi, type PaymentJson } from '../harness/finance';
import { expectReconciled } from '../harness/inventory';
import { posActors, posApi, posStore, saleDoc, saleEvent, shiftCloseEvent } from '../harness/pos';

interface Amounts {
  CASH: string | null;
  TRANSFER: string | null;
  CARD: string | null;
  CREDIT: string | null;
}
interface HandinDayJson {
  tillId: number;
  day: string;
  salesCount: number;
  sold: Amounts;
  tillSold: Amounts;
  sharedWith: string[];
  handedIn: Amounts;
  difference: Amounts;
  cashConfirmed: boolean;
  shifts: { id: number; status: string; cash: string | null; handoverPaymentId: number | null }[];
}
interface HandinViewJson {
  days: HandinDayJson[];
  totals: { totalDifference: string; missing: Record<string, number>; handedIn: Amounts };
}

/**
 * ADR-0310 (owner 2026-12-09): what a till handed in against what it sold, by till and day. The
 * cash is the closed shift's counted cash less the float it kept; the floor organiser's
 * confirmation is the shift's hand-over voucher (never a second close entry), dated the shift's
 * day with the owner's text; the card amount is typed and posts nothing. Synthetic data only.
 */
describe('pos hand-ins (ADR-0310)', () => {
  let app: NestExpressApplication;
  let actors: Awaited<ReturnType<typeof posActors>>;
  let store: Awaited<ReturnType<typeof posStore>>;
  let cola: ProductJson;

  beforeAll(async () => {
    app = await createHttpApp();
    actors = await posActors(app);
    store = await posStore(app, actors.admin, 'HI');
    cola = await store.product('9501', 'Кола', '1000', '20');
    const cashBox = await financeApi(app, actors.admin).cashBox('HI-CASH');
    await store.pos.setSettings({ handoverMoneyAccountId: cashBox.id }).expect(200);
  });
  afterAll(async () => {
    await expectReconciled(app);
    await app.close();
  });

  it('shows the difference by kind, takes the typed card and confirms the cash once', async () => {
    const { clientId, shift } = await store.openShift('50000');
    const base = {
      tillCode: store.till.code,
      shiftClientId: clientId,
      cashierUserId: store.cashierId,
    };
    // 2 × 1300 = 2600: 1300 cash, 1300 card.
    const sale = saleDoc(
      [{ product: cola, qty: '2' }],
      {
        ...base,
        number: store.nextNumber(),
        tenders: [
          { kind: 'CASH', amount: '1300.00', tendered: '1300' },
          { kind: 'CARD', amount: '1300.00' },
        ],
      },
      store.retailPrice,
    );
    const [applied] = await store.replay([saleEvent(sale)]);
    expect(applied?.status).toBe('APPLIED');
    const accountant = posApi(app, actors.accountant);
    const view = async () =>
      (
        await accountant
          .http()
          .get('/api/v1/pos/handins')
          .query({ from: store.today, to: store.today, tillId: store.till.id })
          .set(accountant.auth)
          .expect(200)
      ).body as HandinViewJson;

    // Open: the cash is not known yet, nor the card.
    let day = (await view()).days[0];
    expect(day).toMatchObject({
      tillId: store.till.id,
      day: store.today,
      salesCount: 1,
      sold: { CASH: '1300.00', CARD: '1300.00', TRANSFER: '0.00', CREDIT: '0.00' },
      handedIn: { CASH: null, CARD: null, TRANSFER: '0.00', CREDIT: '0.00' },
    });
    // A cashier's filter (owner 2026-12-09) counts that cashier's sales; alone at the till, the
    // till-day's amounts are theirs too.
    const mine = (
      await accountant
        .http()
        .get('/api/v1/pos/handins')
        .query({
          from: store.today,
          to: store.today,
          tillId: store.till.id,
          cashierUserId: store.cashierId,
        })
        .set(accountant.auth)
        .expect(200)
    ).body as HandinViewJson;
    expect(mine.days[0]).toMatchObject({
      salesCount: 1,
      sold: { CASH: '1300.00', CARD: '1300.00' },
      tillSold: { CASH: '1300.00', CARD: '1300.00' },
      sharedWith: [],
    });

    // Closed 1000 short: counted 50300 with 50000 kept hands in 300.
    const [closed] = await store.replay([
      shiftCloseEvent({ shiftClientId: clientId, countedCash: '50300', floatKept: '50000' }),
    ]);
    expect(closed?.status).toBe('APPLIED');
    day = (await view()).days[0];
    expect(day?.handedIn.CASH).toBe('300.00');
    expect(day?.difference.CASH).toBe('-1000.00');
    expect(day?.cashConfirmed).toBe(false);

    // The organiser types the card's settlement: no difference on the card; it can be taken back.
    await accountant
      .http()
      .put('/api/v1/pos/handins/amount')
      .set(accountant.auth)
      .send({ tillId: store.till.id, day: store.today, kind: 'CARD', amount: '1300' })
      .expect(204);
    const typed = await view();
    expect(typed.days[0]?.difference.CARD).toBe('0.00');
    expect(typed.totals.totalDifference).toBe('-1000.00');
    // A provisional transfer before the bank statement comes (0178), then taken back.
    const amount = (body: object) =>
      accountant.http().put('/api/v1/pos/handins/amount').set(accountant.auth).send(body);
    await amount({
      tillId: store.till.id,
      day: store.today,
      kind: 'TRANSFER',
      amount: '500',
    }).expect(204);
    const provisional = (await view()).days[0];
    expect(provisional?.handedIn.TRANSFER).toBe('500.00');
    expect(provisional?.difference.TRANSFER).toBe('500.00');
    await amount({
      tillId: store.till.id,
      day: store.today,
      kind: 'TRANSFER',
      amount: null,
    }).expect(204);
    expect((await view()).days[0]?.handedIn.TRANSFER).toBe('0.00');
    // A warehouse user may not type it.
    const warehouse = posApi(app, actors.warehouse);
    await warehouse
      .http()
      .put('/api/v1/pos/handins/amount')
      .set(warehouse.auth)
      .send({ tillId: store.till.id, day: store.today, kind: 'CARD', amount: '1' })
      .expect(403);

    // The cash confirmed: the shift's hand-over voucher with the owner's text, once.
    await accountant
      .http()
      .post(`/api/v1/pos/handins/shifts/${shift.id}/cash`)
      .set(accountant.auth)
      .set('Idempotency-Key', 'f5f0b0c4-6f4c-4ad1-9a3b-308000000001')
      .send({})
      .expect(204);
    day = (await view()).days[0];
    expect(day?.cashConfirmed).toBe(true);
    expect(day?.handedIn.CASH).toBe('300.00');
    const paymentId = day?.shifts[0]?.handoverPaymentId ?? 0;
    const voucher = (await financeApi(app, actors.accountant).paymentGet(
      paymentId,
    )) as PaymentJson & {
      description: string;
    };
    expect(voucher).toMatchObject({ kind: 'OTHER_IN', amount: '300.00', paidOn: store.today });
    expect(voucher.description).toBe(`${store.today} Касс 1 - тушаасан бэлэн мөнгө`);
    await accountant
      .http()
      .post(`/api/v1/pos/handins/shifts/${shift.id}/cash`)
      .set(accountant.auth)
      .set('Idempotency-Key', 'f5f0b0c4-6f4c-4ad1-9a3b-308000000002')
      .send({})
      .expect(409);

    // The month counts the day worked and the same difference.
    const month = (
      await accountant
        .http()
        .get('/api/v1/pos/handins/month')
        .query({ month: store.today.slice(0, 7) })
        .set(accountant.auth)
        .expect(200)
    ).body as {
      tills: { tillId: number; daysWorked: number; totals: { totalDifference: string } }[];
    };
    expect(month.tills.find((till) => till.tillId === store.till.id)).toMatchObject({
      daysWorked: 1,
      totals: { totalDifference: '-1000.00' },
    });
  });
});
