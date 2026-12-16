import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHttpApp } from '../harness/apps';
import type { ProductJson } from '../harness/catalog';
import { financeApi } from '../harness/finance';
import { bearer, login, seedUser } from '../harness/identity';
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
    cashierUserId?: number;
    openedByUserId?: number;
    status: string;
    counted?: boolean;
    cash: string | null;
    handoverPaymentId: number | null;
    handoverNumber?: string | null;
    changes?: { oldAmount: string; newAmount: string | null; reason: string | null }[];
  }[];
  cashiers: {
    cashierUserId: number;
    soldCash: string;
    sold: Record<string, string>;
    typed: Record<string, string | null>;
    hasShift: boolean;
    handedIn: Amounts;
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
 * ADR-0346 #6 (owner 2026-12-12): before one shift a day, a cashier closed the shift another had
 * opened to hand in their own drawer, so the count stood under the opener. The floor organiser
 * names whose cash it is; no money moves. Synthetic data only.
 */
describe('pos hand-ins: whose cash a counted shift is (ADR-0346 #6)', () => {
  let app: NestExpressApplication;
  let actors: Awaited<ReturnType<typeof posActors>>;
  let store: Awaited<ReturnType<typeof posStore>>;
  let cola: ProductJson;
  let organiser: string;
  let organiserId: number;

  beforeAll(async () => {
    app = await createHttpApp();
    actors = await posActors(app);
    const user = await seedUser(app, { roles: ['FLOOR_ORGANIZER'] });
    organiserId = user.id;
    organiser = (await login(app, user)).accessToken;
    store = await posStore(app, actors.admin, 'HW');
    cola = await store.product('9503', 'Кола', '1000', '20');
    const cashBox = await financeApi(app, actors.admin).cashBox('HW-CASH');
    await store.pos.setSettings({ handoverMoneyAccountId: cashBox.id }).expect(200);
  });
  afterAll(async () => {
    await expectReconciled(app);
    await app.close();
  });

  it('moves a counted shift’s cash to the cashier whose drawer it was', async () => {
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
    await store.replay([sell(store.cashierId), sell(store.supervisorId)]);
    // The second cashier closes the first's shift with her own drawer (1300).
    const [closed] = await store.replay([
      {
        kind: 'SHIFT_CLOSED',
        clientId,
        shiftClosed: {
          clientId,
          closedAt: new Date().toISOString(),
          countedCash: '1300.00',
          floatKept: '0.00',
          note: null,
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
    const cash = (day: HandinDayJson | undefined, userId: number) =>
      day?.cashiers.find((row) => row.cashierUserId === userId)?.handedIn;
    let day = (await view()).days[0];
    expect(day?.shifts[0]).toMatchObject({ id: shift.id, cashierUserId: store.cashierId });
    expect(cash(day, store.cashierId)?.CASH).toBe('1300.00');
    expect(cash(day, store.supervisorId)?.CASH).toBeNull();

    const setOwner = (cashierUserId: number) =>
      who
        .http()
        .put(`/api/v1/pos/handins/shifts/${shift.id}/cashier`)
        .set(who.auth)
        .send({ cashierUserId });
    // Only a cashier who sold at the till that day (or the opener) can own it.
    await setOwner(organiserId).expect(422);
    await setOwner(store.supervisorId).expect(204);
    day = (await view()).days[0];
    expect(day?.shifts[0]).toMatchObject({
      id: shift.id,
      cashierUserId: store.supervisorId,
      openedByUserId: store.cashierId,
    });
    expect(cash(day, store.supervisorId)?.CASH).toBe('1300.00');
    expect(cash(day, store.cashierId)?.CASH).toBeNull();
    // The till-day's cash is unchanged: the same count, now under its owner.
    expect(day?.handedIn.CASH).toBe('1300.00');

    // Back to the opener.
    await setOwner(store.cashierId).expect(204);
    day = (await view()).days[0];
    expect(cash(day, store.cashierId)?.CASH).toBe('1300.00');

    // ADR-0354: the organiser confirms it, changes the amount, then takes it back; each change is
    // kept, the shift is unconfirmed again, and the books still reconcile (afterAll).
    await who
      .http()
      .post(`/api/v1/pos/handins/shifts/${shift.id}/cash`)
      .set(who.auth)
      .set('Idempotency-Key', randomUUID())
      .send({})
      .expect(204);
    day = (await view()).days[0];
    const first = day?.shifts[0]?.handoverNumber;
    expect(day?.shifts[0]).toMatchObject({ status: 'HANDED_OVER', cash: '1300.00', changes: [] });
    const change = (amount: string | null) =>
      who
        .http()
        .put(`/api/v1/pos/handins/shifts/${shift.id}/cash`)
        .set(who.auth)
        .send({ amount, reason: 'тоолж шалгав' });
    await change('1250').expect(204);
    day = (await view()).days[0];
    expect(day?.shifts[0]).toMatchObject({ status: 'HANDED_OVER', cash: '1250.00' });
    expect(day?.shifts[0]?.handoverNumber).not.toBe(first);
    expect(day?.shifts[0]?.changes).toEqual([
      expect.objectContaining({
        oldAmount: '1300.00',
        newAmount: '1250.00',
        reason: 'тоолж шалгав',
      }),
    ]);
    await change(null).expect(204);
    day = (await view()).days[0];
    expect(day?.shifts[0]).toMatchObject({ status: 'CLOSED', handoverPaymentId: null });
    expect(day?.shifts[0]?.changes).toEqual([
      expect.objectContaining({ oldAmount: '1250.00', newAmount: null }),
      expect.objectContaining({ oldAmount: '1300.00', newAmount: '1250.00' }),
    ]);
    // Taken back, it can be confirmed again.
    await who
      .http()
      .post(`/api/v1/pos/handins/shifts/${shift.id}/cash`)
      .set(who.auth)
      .set('Idempotency-Key', randomUUID())
      .send({ amount: '1300' })
      .expect(204);
    // Its voucher voided in Finance first: taking the shift back only frees it.
    day = (await view()).days[0];
    const voucherId = day?.shifts[0]?.handoverPaymentId;
    // A shift's handover is not deleted from Finance (ADR-0362 #10): it is undone from the cash desk.
    const refused = await who
      .http()
      .post(`/api/v1/payments/${voucherId}/delete`)
      .set(bearer(actors.admin))
      .send({ reason: 'давхар' })
      .expect(409);
    expect((refused.body as { code: string }).code).toBe('PAYMENT_TILL_HANDIN');
    await who
      .http()
      .post(`/api/v1/payments/${voucherId}/void`)
      .set(bearer(actors.admin))
      .set('Idempotency-Key', randomUUID())
      .send({ reason: 'давхар' })
      .expect(200);
    await change(null).expect(204);
    day = (await view()).days[0];
    expect(day?.shifts[0]).toMatchObject({ status: 'CLOSED', handoverPaymentId: null });
    expect(day?.shifts[0]?.changes).toHaveLength(3);
  });
});
