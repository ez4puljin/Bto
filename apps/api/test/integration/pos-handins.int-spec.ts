import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHttpApp } from '../harness/apps';
import type { ProductJson } from '../harness/catalog';
import { financeApi, type PaymentJson } from '../harness/finance';
import { login, seedUser } from '../harness/identity';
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
  shifts: {
    id: number;
    status: string;
    counted?: boolean;
    cash: string | null;
    handoverPaymentId: number | null;
  }[];
  cashiers: {
    cashierUserId: number;
    soldCash: string;
    sold: Record<string, string>;
    typed: Record<string, string | null>;
    hasShift: boolean;
    counted?: { amount: string; counts: { note: number; count: number }[] } | null;
    amount: string | null;
    paymentId: number | null;
    paymentNumber: string | null;
    enteredBy: string | null;
    updatedBy: string | null;
  }[];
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

  it('ADR-0339: types the cash of a cashier without a shift of their own and posts it at once', async () => {
    const { clientId } = await store.openShift('0', 2);
    // The supervisor sells under the cashier's shift (a shared till-day, as on 2026-12-07).
    const sale = saleDoc(
      [{ product: cola, qty: '1' }],
      {
        tillCode: store.till.code,
        shiftClientId: clientId,
        cashierUserId: store.supervisorId,
        number: store.nextNumber(),
        tenders: [{ kind: 'CASH', amount: '1300.00', tendered: '1300' }],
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
          .query({
            from: store.today,
            to: store.today,
            tillId: store.till.id,
            cashierUserId: store.supervisorId,
          })
          .set(accountant.auth)
          .expect(200)
      ).body as HandinViewJson;
    let day = (await view()).days[0];
    expect(day?.handedIn.CASH).toBeNull();
    expect(day?.cashiers).toEqual([
      expect.objectContaining({
        cashierUserId: store.supervisorId,
        soldCash: '1300.00',
        hasShift: false,
        amount: null,
      }),
    ]);
    const put = (who: ReturnType<typeof posApi>, amount: string | null) =>
      who.http().put('/api/v1/pos/handins/cash').set(who.auth).send({
        tillId: store.till.id,
        day: store.today,
        cashierUserId: store.supervisorId,
        amount,
      });
    // Not the warehouse's right; only whole tugrik; only a cashier who sold there that day.
    await put(posApi(app, actors.warehouse), '1300').expect(403);
    await put(accountant, '1300.50').expect(422);
    await accountant
      .http()
      .put('/api/v1/pos/handins/cash')
      .set(accountant.auth)
      .send({
        tillId: store.till.id,
        day: store.today,
        cashierUserId: 999_999,
        amount: '5',
      })
      .expect(422);

    // Typed: the cash receipt voucher at once, into the hand-over box, with the owner's text.
    await put(accountant, '1200').expect(204);
    day = (await view()).days[0];
    const typed = day?.cashiers[0];
    expect(day?.handedIn.CASH).toBe('1200.00');
    expect(day?.difference.CASH).toBe('-100.00');
    expect(typed).toMatchObject({ amount: '1200.00', updatedBy: null });
    expect(typed?.enteredBy).not.toBeNull();
    const finance = financeApi(app, actors.accountant);
    const first = (await finance.paymentGet(typed?.paymentId ?? 0)) as PaymentJson & {
      description: string;
      status: string;
    };
    expect(first).toMatchObject({ kind: 'OTHER_IN', amount: '1200.00', paidOn: store.today });
    expect(first.description).toBe(`${store.today} Касс 1 - тушаасан бэлэн мөнгө`);

    // The same amount again changes nothing; a new amount cancels the voucher and posts the new.
    await put(accountant, '1200').expect(204);
    expect((await view()).days[0]?.cashiers[0]?.paymentId).toBe(typed?.paymentId);
    await put(accountant, '1300').expect(204);
    day = (await view()).days[0];
    const changed = day?.cashiers[0];
    expect(changed?.amount).toBe('1300.00');
    expect(changed?.paymentId).not.toBe(typed?.paymentId);
    expect(changed?.updatedBy).not.toBeNull();
    expect(day?.difference.CASH).toBe('0.00');
    expect(((await finance.paymentGet(typed?.paymentId ?? 0)) as { status: string }).status).toBe(
      'VOID',
    );

    // Taken back: its voucher cancelled, the cash unknown again.
    await put(accountant, null).expect(204);
    day = (await view()).days[0];
    expect(day?.handedIn.CASH).toBeNull();
    expect(day?.cashiers[0]?.amount).toBeNull();
    expect(((await finance.paymentGet(changed?.paymentId ?? 0)) as { status: string }).status).toBe(
      'VOID',
    );

    // ADR-0339 #5: the transfer, card and credit are confirmed cashier by cashier on a shared day.
    await accountant
      .http()
      .put('/api/v1/pos/handins/amount')
      .set(accountant.auth)
      .send({
        tillId: store.till.id,
        day: store.today,
        kind: 'CARD',
        amount: '0',
        cashierUserId: store.supervisorId,
      })
      .expect(204);
    day = (await view()).days[0];
    expect(day?.handedIn.CARD).toBe('0.00');
    expect(day?.cashiers[0]).toMatchObject({
      sold: { CASH: '1300.00', CARD: '0.00' },
      typed: { CARD: '0.00', TRANSFER: null },
    });
    await accountant
      .http()
      .put('/api/v1/pos/handins/amount')
      .set(accountant.auth)
      .send({
        tillId: store.till.id,
        day: store.today,
        kind: 'CARD',
        amount: '1',
        cashierUserId: 999_999,
      })
      .expect(422);

    // The hand-in account is the store's choice (POS_CASH's unless set).
    const settings = (await store.pos.setSettings({ handinGlAccountId: null }).expect(200))
      .body as { handinGlAccountId: number | null };
    expect(settings.handinGlAccountId).toBeNull();
  });
});

/**
 * ADR-0346 (owner 2026-12-12): a till's shift closes once a day, by the system at the day's end
 * when nobody closed it, without a count; each cashier counts their own cash at the till (the day
 * count) and the floor organiser confirms it, or types what was given. Synthetic data only.
 */
describe('pos hand-ins: one shift a day, cashiers count their own (ADR-0346)', () => {
  let app: NestExpressApplication;
  let actors: Awaited<ReturnType<typeof posActors>>;
  let store: Awaited<ReturnType<typeof posStore>>;
  let cola: ProductJson;
  let organiser: string;

  beforeAll(async () => {
    app = await createHttpApp();
    actors = await posActors(app);
    organiser = (await login(app, await seedUser(app, { roles: ['FLOOR_ORGANIZER'] }))).accessToken;
    store = await posStore(app, actors.admin, 'HK');
    cola = await store.product('9502', 'Кола', '1000', '20');
    const cashBox = await financeApi(app, actors.admin).cashBox('HK-CASH');
    await store.pos.setSettings({ handoverMoneyAccountId: cashBox.id }).expect(200);
  });
  afterAll(async () => {
    await expectReconciled(app);
    await app.close();
  });

  it('closes without a count, shows each cashier’s till count and confirms it', async () => {
    const { clientId, shift } = await store.openShift('0');
    const sell = (cashierUserId: number) =>
      saleEvent(
        saleDoc(
          [{ product: cola, qty: '1' }],
          {
            tillCode: store.till.code,
            shiftClientId: clientId,
            cashierUserId,
            number: store.nextNumber(),
            tenders: [{ kind: 'CASH', amount: '1300.00', tendered: '1300' }],
          },
          store.retailPrice,
        ),
      );
    // Two cashiers sell under the one shift of the till's day.
    const sold = await store.replay([sell(store.cashierId), sell(store.supervisorId)]);
    expect(sold.map((row) => row.status)).toEqual(['APPLIED', 'APPLIED']);
    // The first counts her notes at the till (1000 + 3 × 100 = 1300).
    const countId = randomUUID();
    const [count] = await store.replay([
      {
        kind: 'DAY_COUNT',
        clientId: countId,
        dayCount: {
          clientId: countId,
          tillCode: store.till.code,
          day: store.today,
          cashierUserId: store.cashierId,
          counts: [
            { note: 1000, count: 1 },
            { note: 100, count: 3 },
          ],
          total: '1300.00',
          countedAt: new Date().toISOString(),
        },
      },
    ]);
    expect(count?.status).toBe('APPLIED');
    // The till server closes the shift at the day's end, nobody having counted it.
    const [closed] = await store.replay([
      {
        kind: 'SHIFT_CLOSED',
        clientId,
        shiftClosed: {
          clientId,
          closedAt: new Date().toISOString(),
          countedCash: '0.00',
          floatKept: '0.00',
          note: null,
          autoClosed: true,
        },
      },
    ]);
    expect(closed?.status).toBe('APPLIED');

    const who = posApi(app, organiser);
    const view = async () =>
      (
        await who
          .http()
          .get('/api/v1/pos/handins')
          .query({ from: store.today, to: store.today, tillId: store.till.id })
          .set(who.auth)
          .expect(200)
      ).body as HandinViewJson;
    let day = (await view()).days[0];
    // The system's close hands in nothing: no zero count, no shortage of the whole day's cash.
    expect(day?.shifts).toEqual([
      expect.objectContaining({ id: shift.id, status: 'CLOSED', counted: false, cash: null }),
    ]);
    const cashier = () => day?.cashiers.find((row) => row.cashierUserId === store.cashierId);
    const other = () => day?.cashiers.find((row) => row.cashierUserId === store.supervisorId);
    expect(cashier()).toMatchObject({
      hasShift: false,
      amount: null,
      counted: {
        amount: '1300.00',
        counts: [
          { note: 1000, count: 1 },
          { note: 100, count: 3 },
        ],
      },
    });
    expect(other()).toMatchObject({ hasShift: false, amount: null, counted: null });
    // The second cashier's cash is not known yet: the day's is not either.
    expect(day?.handedIn.CASH).toBeNull();
    expect(day?.cashConfirmed).toBe(false);

    // The organiser confirms the first as counted and types the second's 1200.
    const put = (cashierUserId: number, amount: string) =>
      who
        .http()
        .put('/api/v1/pos/handins/cash')
        .set(who.auth)
        .send({ tillId: store.till.id, day: store.today, cashierUserId, amount })
        .expect(204);
    await put(store.cashierId, '1300');
    day = (await view()).days[0];
    expect(cashier()?.amount).toBe('1300.00');
    expect(cashier()?.paymentId).not.toBeNull();
    expect(day?.cashConfirmed).toBe(false);
    await put(store.supervisorId, '1200');
    day = (await view()).days[0];
    expect(day?.handedIn.CASH).toBe('2500.00');
    expect(day?.difference.CASH).toBe('-100.00');
    expect(day?.cashConfirmed).toBe(true);
  });
});
