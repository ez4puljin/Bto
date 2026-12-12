import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHttpApp } from '../harness/apps';
import type { ProductJson } from '../harness/catalog';
import { financeApi } from '../harness/finance';
import { login, seedUser } from '../harness/identity';
import { expectReconciled } from '../harness/inventory';
import { posActors, posApi, posStore, saleDoc, saleEvent } from '../harness/pos';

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
