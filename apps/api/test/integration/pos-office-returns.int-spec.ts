import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { StockQueryService } from '../../src/modules/inventory';
import { createHttpApp } from '../harness/apps';
import type { ProductJson } from '../harness/catalog';
import { financeApi } from '../harness/finance';
import { login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi } from '../harness/inventory';
import { posActors, posApi, posStore, saleDoc, saleEvent } from '../harness/pos';

interface ReturnableJson {
  saleId: number;
  number: string;
  warehouseId: number;
  windowDays: number;
  withinWindow: boolean;
  block: string | null;
  lines: { saleLineId: number; lineNo: number; returnableQty: string; returnableAmount: string }[];
}
interface ReturnJson {
  id: number;
  number: string;
  mode: string;
  warehouseId: number;
  returnedTotal: string;
  givenTotal: string;
  difference: string;
  paymentId: number | null;
  paymentNumber: string | null;
  journalNumber: string | null;
  receiptState: string;
  lines: { side: string; sku: string; qty: string; total: string; damaged: boolean }[];
}
interface QuoteJson {
  returnedTotal: string;
  givenTotal: string;
  difference: string;
}

/**
 * «Супермаркетын буцаалт» (ADR-0350): the floor organiser takes a till's sale back at the office.
 * The goods return to the hall the sale sold from (DAMAGED when marked), a cash return pays their
 * money out of the named cash box at once, an exchange hands other goods over from the same hall
 * and moves only the difference, either way. Synthetic data only.
 */
describe('pos office returns (ADR-0350)', () => {
  let app: NestExpressApplication;
  let actors: Awaited<ReturnType<typeof posActors>>;
  let store: Awaited<ReturnType<typeof posStore>>;
  let organiser: ReturnType<typeof posApi>;
  let cola: ProductJson; // 1300
  let bread: ProductJson; // 2600
  let gum: ProductJson; // 650
  let shiftClientId: string;
  let cashBoxId: number;

  const onHand = async (product: ProductJson, binId = store.salesfloor.id): Promise<string> => {
    const content = await app.get(StockQueryService).ofBin(binId);
    return content.lines.find((line) => line.product.id === product.id)?.onHand.toFixed() ?? '0';
  };
  const cash = async (): Promise<string> => {
    const accounts = await financeApi(app, actors.admin).moneyAccounts();
    return String(accounts.find((account) => account.id === cashBoxId)?.balance);
  };
  const unitOf = (product: ProductJson) => {
    const unit = product.units.find((entry) => entry.isBase);
    if (!unit) throw new Error('no base unit');
    return unit.id;
  };
  /** Sells through the till's replay and returns the receipt number. */
  const sell = async (
    lines: { product: ProductJson; qty: string; vatRatePct?: string }[],
    options: { soldAt?: Date } = {},
  ): Promise<string> => {
    const number = store.nextNumber();
    const doc = saleDoc(
      lines,
      {
        tillCode: store.till.code,
        shiftClientId,
        cashierUserId: store.cashierId,
        number,
        ...options,
      },
      store.retailPrice,
    );
    const [outcome] = await store.replay([saleEvent(doc)]);
    if (outcome?.status !== 'APPLIED') throw new Error(`sale: ${JSON.stringify(outcome)}`);
    return number;
  };
  const find = async (number: string): Promise<ReturnableJson> =>
    (
      await organiser
        .http()
        .get('/api/v1/pos/office-returns/sale')
        .query({ number })
        .set(organiser.auth)
        .expect(200)
    ).body as ReturnableJson;
  const post = (body: Record<string, unknown>, key: string = randomUUID()) =>
    organiser
      .http()
      .post('/api/v1/pos/office-returns')
      .set(organiser.auth)
      .set('Idempotency-Key', key)
      .send(body);

  beforeAll(async () => {
    app = await createHttpApp();
    actors = await posActors(app);
    store = await posStore(app, actors.admin, 'OR');
    cola = await store.product('9701', 'Кола', '1000', '20');
    bread = await store.product('9702', 'Талх', '2000', '20');
    gum = await store.product('9703', 'Бохь', '500', '20');
    shiftClientId = (await store.openShift('50000')).clientId;
    organiser = posApi(
      app,
      (await login(app, await seedUser(app, { roles: ['FLOOR_ORGANIZER'] }))).accessToken,
    );
  });
  afterAll(async () => {
    await expectReconciled(app);
    await app.close();
  });

  it('refuses money while no cash box is named, then takes the setting', async () => {
    const number = await sell([{ product: cola, qty: '1' }]);
    const sale = await find(number);
    expect(sale).toMatchObject({ windowDays: 7, withinWindow: true, block: null });
    // A part of the number finds it too (owner 2026-12-13): the day and the counter without the till.
    const part = number.slice(number.indexOf('-') + 1);
    expect(part.length).toBeGreaterThan(4);
    expect(await find(part)).toMatchObject({ saleId: sale.saleId, number, others: [] });
    await organiser
      .http()
      .get('/api/v1/pos/office-returns/sale')
      .query({ number: '%_%_' })
      .set(organiser.auth)
      .expect(404);
    const body = {
      saleId: sale.saleId,
      mode: 'CASH',
      lines: [{ saleLineId: sale.lines[0]?.saleLineId, qty: '1' }],
    };
    const refused = await post(body).expect(409);
    expect((refused.body as { code: string }).code).toBe('POS_OFFICE_RETURN_NOT_SET');
    expect(await onHand(cola)).toBe('19');

    cashBoxId = (await financeApi(app, actors.admin).cashBox('OR-CASH')).id;
    const admin = posApi(app, actors.admin);
    // The setting is the admin's; the organiser only reads it.
    await organiser
      .http()
      .put('/api/v1/pos/office-returns/settings')
      .set(organiser.auth)
      .send({ moneyAccountId: cashBoxId, windowDays: 7 })
      .expect(403);
    await admin
      .http()
      .put('/api/v1/pos/office-returns/settings')
      .set(admin.auth)
      .send({ moneyAccountId: cashBoxId, windowDays: 7 })
      .expect(200);
    // Another role has no way in.
    const office = posApi(app, actors.office);
    await office
      .http()
      .get('/api/v1/pos/office-returns/sale')
      .query({ number })
      .set(office.auth)
      .expect(403);
  });

  it('pays a cash return from the cash box and puts the goods back, once', async () => {
    const number = await sell([
      { product: cola, qty: '3' },
      { product: bread, qty: '1' },
    ]);
    const colaBefore = await onHand(cola);
    const before = await cash();
    const sale = await find(number);
    const colaLine = sale.lines[0];
    const breadLine = sale.lines[1];
    expect(colaLine).toMatchObject({ returnableQty: '3', returnableAmount: '3900.00' });

    const key = randomUUID();
    const body = {
      saleId: sale.saleId,
      mode: 'CASH',
      lines: [
        { saleLineId: colaLine?.saleLineId, qty: '2' },
        { saleLineId: breadLine?.saleLineId, qty: '1', damaged: true },
      ],
      note: 'Худалдан авагч буцаав',
    };
    const created = (await post(body, key).expect(201)).body as ReturnJson;
    expect(created).toMatchObject({
      mode: 'CASH',
      warehouseId: store.store.id,
      returnedTotal: '5200.00',
      givenTotal: '0.00',
      difference: '5200.00',
    });
    expect(created.number).toMatch(/^PR-\d{4}-\d{6}$/);
    expect(created.paymentNumber).not.toBeNull();
    expect(created.journalNumber).not.toBeNull();
    // The same press again is the same return.
    const again = (await post(body, key)).body as ReturnJson;
    expect(again.id).toBe(created.id);

    expect(await onHand(cola)).toBe(String(Number.parseInt(colaBefore, 10) + 2));
    const damaged = await inventoryApi(app, actors.admin).systemBin(store.store.id, 'DAMAGED');
    expect(await onHand(bread, damaged.id)).toBe('1');
    expect(Number.parseFloat(await cash()) - Number.parseFloat(before)).toBe(-5200);

    // What is left: one cola; more is refused, the rest goes.
    const left = await find(number);
    expect(left.lines[0]).toMatchObject({ returnableQty: '1', returnableAmount: '1300.00' });
    expect(left.lines[1]).toMatchObject({ returnableQty: '0', returnableAmount: '0.00' });
    const tooMany = await post({
      saleId: sale.saleId,
      mode: 'CASH',
      lines: [{ saleLineId: colaLine?.saleLineId, qty: '2' }],
    });
    expect(tooMany.status).toBeGreaterThanOrEqual(400);
    expect((tooMany.body as { code: string }).code).toBe('POS_RETURN_EXCEEDS');
    await post({
      saleId: sale.saleId,
      mode: 'CASH',
      lines: [{ saleLineId: colaLine?.saleLineId, qty: '1' }],
    }).expect(201);
    expect(Number.parseFloat(await cash()) - Number.parseFloat(before)).toBe(-6500);
  });

  it('exchanges for dearer goods: the difference comes into the cash box', async () => {
    const number = await sell([{ product: cola, qty: '1' }]);
    const sale = await find(number);
    const [colaBefore, breadBefore, before] = [
      await onHand(cola),
      await onHand(bread),
      await cash(),
    ];
    const body = {
      saleId: sale.saleId,
      mode: 'EXCHANGE',
      lines: [{ saleLineId: sale.lines[0]?.saleLineId, qty: '1' }],
      given: [{ productUnitId: unitOf(bread), qty: '1' }],
    };
    const quote = (
      await organiser
        .http()
        .post('/api/v1/pos/office-returns/quote')
        .set(organiser.auth)
        .send(body)
        .expect(200)
    ).body as QuoteJson;
    expect(quote).toMatchObject({
      returnedTotal: '1300.00',
      givenTotal: '2600.00',
      difference: '-1300.00',
    });
    // The sums wrote nothing.
    expect(await onHand(cola)).toBe(colaBefore);

    const created = (await post(body).expect(201)).body as ReturnJson;
    expect(created).toMatchObject({
      mode: 'EXCHANGE',
      returnedTotal: '1300.00',
      givenTotal: '2600.00',
      difference: '-1300.00',
      receiptState: 'NONE',
    });
    expect(created.paymentNumber).not.toBeNull();
    expect(created.lines.map((line) => line.side)).toEqual(['RETURNED', 'GIVEN']);
    expect(await onHand(cola)).toBe(String(Number.parseInt(colaBefore, 10) + 1));
    expect(await onHand(bread)).toBe(String(Number.parseInt(breadBefore, 10) - 1));
    expect(Number.parseFloat(await cash()) - Number.parseFloat(before)).toBe(1300);
  });

  it('exchanges for cheaper goods: the difference leaves the cash box; equal moves none', async () => {
    const number = await sell([{ product: bread, qty: '2' }]);
    const sale = await find(number);
    const [gumBefore, before] = [await onHand(gum), await cash()];
    const cheaper = (
      await post({
        saleId: sale.saleId,
        mode: 'EXCHANGE',
        lines: [{ saleLineId: sale.lines[0]?.saleLineId, qty: '1' }],
        given: [{ productUnitId: unitOf(gum), qty: '2' }],
      }).expect(201)
    ).body as ReturnJson;
    expect(cheaper).toMatchObject({
      returnedTotal: '2600.00',
      givenTotal: '1300.00',
      difference: '1300.00',
    });
    expect(await onHand(gum)).toBe(String(Number.parseInt(gumBefore, 10) - 2));
    expect(Number.parseFloat(await cash()) - Number.parseFloat(before)).toBe(-1300);

    const equal = (
      await post({
        saleId: sale.saleId,
        mode: 'EXCHANGE',
        lines: [{ saleLineId: sale.lines[0]?.saleLineId, qty: '1' }],
        given: [{ productUnitId: unitOf(cola), qty: '2' }],
      }).expect(201)
    ).body as ReturnJson;
    expect(equal).toMatchObject({ difference: '0.00', paymentId: null, paymentNumber: null });
    expect(equal.journalNumber).not.toBeNull();
    expect(Number.parseFloat(await cash()) - Number.parseFloat(before)).toBe(-1300);
  });

  it('refuses a receipt older than the window and a wrong shape', async () => {
    const number = await sell([{ product: cola, qty: '1' }]);
    const sale = await find(number);
    const line = sale.lines[0]?.saleLineId;
    // Cash with goods, an exchange without.
    await post({
      saleId: sale.saleId,
      mode: 'CASH',
      lines: [{ saleLineId: line, qty: '1' }],
      given: [{ productUnitId: unitOf(gum), qty: '1' }],
    }).expect(422);
    await post({
      saleId: sale.saleId,
      mode: 'EXCHANGE',
      lines: [{ saleLineId: line, qty: '1' }],
    }).expect(422);

    const admin = posApi(app, actors.admin);
    const settings = (days: number) =>
      admin
        .http()
        .put('/api/v1/pos/office-returns/settings')
        .set(admin.auth)
        .send({ moneyAccountId: cashBoxId, windowDays: days })
        .expect(200);
    // The company became a VAT payer today (the harness), so the older sale carries none.
    const old = await sell([{ product: cola, qty: '1', vatRatePct: '0' }], {
      soldAt: new Date(Date.now() - 3 * 24 * 3600 * 1000),
    });
    await settings(2);
    const late = await find(old);
    expect(late.withinWindow).toBe(false);
    const refused = await post({
      saleId: late.saleId,
      mode: 'CASH',
      lines: [{ saleLineId: late.lines[0]?.saleLineId, qty: '1' }],
    });
    expect((refused.body as { code: string }).code).toBe('POS_RETURN_WINDOW');
    await settings(7);
    await post({
      saleId: late.saleId,
      mode: 'CASH',
      lines: [{ saleLineId: late.lines[0]?.saleLineId, qty: '1' }],
    }).expect(201);
  });
});
