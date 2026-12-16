import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { businessDate } from '@tugeel/shared/time';
import { ArLedgerService } from '../../src/modules/finance';
import { StockQueryService } from '../../src/modules/inventory';
import { createHttpApp } from '../harness/apps';
import type { ProductJson } from '../harness/catalog';
import { financeApi } from '../harness/finance';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi } from '../harness/inventory';
import { type CustomerJson, partnersApi } from '../harness/partners';
import { posActors, posApi, posStore, saleDoc, saleEvent } from '../harness/pos';

interface ReturnableJson {
  saleId: number;
  number: string;
  warehouseId: number;
  windowDays: number;
  withinWindow: boolean;
  block: string | null;
  creditOnly: boolean;
  creditCustomerName: string | null;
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
  creditNoteId: number | null;
  creditNoteNumber: string | null;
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
  /** Sells on a customer's credit: wholly, or with `cash` of it paid at the till. */
  const sellOnCredit = async (
    customer: CustomerJson,
    lines: { product: ProductJson; qty: string }[],
    cash: string | null = null,
  ): Promise<string> => {
    const number = store.nextNumber();
    const doc = saleDoc(
      lines,
      { tillCode: store.till.code, shiftClientId, cashierUserId: store.cashierId, number },
      store.retailPrice,
    );
    const total = Number.parseFloat(String(doc.total));
    const paid = cash === null ? 0 : Number.parseFloat(cash);
    const [outcome] = await store.replay([
      saleEvent({
        ...doc,
        tenders: [
          ...(paid > 0 ? [{ kind: 'CASH', amount: paid.toFixed(2), tendered: null }] : []),
          { kind: 'CREDIT', amount: (total - paid).toFixed(2), tendered: null },
        ],
        customerId: customer.id,
      }),
    ]);
    if (outcome?.status !== 'APPLIED') throw new Error(`credit sale: ${JSON.stringify(outcome)}`);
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

  it('takes a credit sale back off the customer debt: no money, the goods named (ADR-0364)', async () => {
    const finance = financeApi(app, actors.admin);
    const customer = await partnersApi(app, actors.admin).customer({ name: 'Зээлийн дэлгүүр OR' });
    const number = await sellOnCredit(customer, [
      { product: cola, qty: '3' },
      { product: bread, qty: '1' },
    ]);
    expect((await finance.balance(customer.id)).balance).toBe('6500.00');
    const sale = await find(number);
    expect(sale).toMatchObject({
      block: null,
      creditOnly: true,
      creditCustomerName: 'Зээлийн дэлгүүр OR',
    });
    const colaLine = sale.lines[0]?.saleLineId;
    const [colaBefore, cashBefore] = [await onHand(cola), await cash()];
    const count = async () => ({
      payments: (await finance.payments({ limit: 1 })).total,
      returns: (await finance.journalList({ source: 'AUTO_POS_RETURN', limit: 100 })).data.length,
    });
    const before = await count();

    // A credit sale has one way: neither money nor other goods.
    const lines = [{ saleLineId: colaLine, qty: '2' }];
    await post({ saleId: sale.saleId, mode: 'CASH', lines }).expect(422);
    await post({
      saleId: sale.saleId,
      mode: 'EXCHANGE',
      lines,
      given: [{ productUnitId: unitOf(gum), qty: '1' }],
    }).expect(422);
    await post({
      saleId: sale.saleId,
      mode: 'CREDIT',
      lines,
      given: [{ productUnitId: unitOf(gum), qty: '1' }],
    }).expect(422);
    expect(await onHand(cola)).toBe(colaBefore);

    const created = (await post({ saleId: sale.saleId, mode: 'CREDIT', lines }).expect(201))
      .body as ReturnJson;
    expect(created).toMatchObject({
      mode: 'CREDIT',
      returnedTotal: '2600.00',
      givenTotal: '0.00',
      difference: '0.00',
      paymentId: null,
      paymentNumber: null,
      journalNumber: null,
      receiptState: 'NONE',
    });
    expect(created.creditNoteId).not.toBeNull();
    expect(created.creditNoteNumber).not.toBeNull();
    // The goods are back on the hall, the debt is lower by exactly their money, no money moved.
    expect(await onHand(cola)).toBe(String(Number.parseInt(colaBefore, 10) + 2));
    expect((await finance.balance(customer.id)).balance).toBe('3900.00');
    expect(await cash()).toBe(cashBefore);
    expect(await count()).toEqual(before);
    const soldRow = (await store.pos.sales({ tillId: store.till.id })).data.find(
      (row) => row.number === number,
    );
    const invoiceId = ((await store.pos.sale(soldRow?.id ?? 0)) as unknown as { invoiceId: number })
      .invoiceId;
    expect(await finance.invoice(invoiceId)).toMatchObject({
      total: '6500.00',
      openAmount: '3900.00',
    });

    // The statement names it, and the credit note opened from there lists the goods.
    const ledger = await finance.ledger(customer.id);
    const row = ledger.data.find((entry) => entry.docNumber === created.creditNoteNumber);
    expect(row).toMatchObject({
      kind: 'CREDIT_NOTE',
      docType: 'CREDIT_NOTE',
      debit: '0.00',
      credit: '2600.00',
      balanceAfter: '3900.00',
    });
    expect((row as unknown as { docId: number }).docId).toBe(created.creditNoteId);
    const note = (
      await organiser
        .http()
        .get(`/api/v1/credit-notes/${created.creditNoteId}`)
        .set(bearer(actors.admin))
        .expect(200)
    ).body as {
      number: string;
      reason: string;
      total: string;
      allocatedAmount: string;
      warehouseId: number | null;
      lines: {
        productName: string;
        qty: string;
        uomName: string;
        unitPrice: string;
        total: string;
      }[];
    };
    expect(note).toMatchObject({
      number: created.creditNoteNumber,
      reason: created.number,
      total: '2600.00',
      allocatedAmount: '2600.00',
      warehouseId: null,
    });
    expect(note.lines).toHaveLength(1);
    expect(note.lines[0]).toMatchObject({
      productName: 'Кола',
      unitPrice: '1300.00',
      total: '2600.00',
    });
    expect(Number.parseFloat(note.lines[0]?.qty ?? '0')).toBe(2);
    const listed = (
      await organiser.http().get('/api/v1/pos/office-returns').set(organiser.auth).expect(200)
    ).body as { data: ReturnJson[] };
    expect(listed.data.find((entry) => entry.id === created.id)).toMatchObject({
      mode: 'CREDIT',
      creditNoteNumber: created.creditNoteNumber,
    });

    // A second return takes no more than what is left: one cola.
    expect((await find(number)).lines[0]).toMatchObject({
      returnableQty: '1',
      returnableAmount: '1300.00',
    });
    const tooMany = await post({
      saleId: sale.saleId,
      mode: 'CREDIT',
      lines: [{ saleLineId: colaLine, qty: '2' }],
    });
    expect(tooMany.status).toBe(422);
    expect((tooMany.body as { code: string }).code).toBe('POS_RETURN_EXCEEDS');
    expect((await finance.balance(customer.id)).balance).toBe('3900.00');

    // A cash sale has no debt to take it off; a sale partly on credit stays the till's.
    const cashSale = await find(await sell([{ product: gum, qty: '1' }]));
    expect(cashSale.creditOnly).toBe(false);
    await post({
      saleId: cashSale.saleId,
      mode: 'CREDIT',
      lines: [{ saleLineId: cashSale.lines[0]?.saleLineId, qty: '1' }],
    }).expect(422);
    const partly = await find(await sellOnCredit(customer, [{ product: cola, qty: '2' }], '1000'));
    expect(partly).toMatchObject({ block: 'CREDIT', creditOnly: false });
    const blocked = await post({
      saleId: partly.saleId,
      mode: 'CREDIT',
      lines: [{ saleLineId: partly.lines[0]?.saleLineId, qty: '1' }],
    });
    expect((blocked.body as { code: string }).code).toBe('POS_OFFICE_RETURN_BLOCKED');
    const run = await app.get(ArLedgerService).reconcile('MANUAL');
    expect(run.status).toBe('OK');
  });

  it('a credit sale already paid: the returned money stays an open credit of the customer', async () => {
    const finance = financeApi(app, actors.admin);
    const customer = await partnersApi(app, actors.admin).customer({ name: 'Төлсөн дэлгүүр OR' });
    const number = await sellOnCredit(customer, [{ product: bread, qty: '2' }]);
    const sale = await find(number);
    const soldRow = (await store.pos.sales({ tillId: store.till.id })).data.find(
      (row) => row.number === number,
    );
    const invoiceId = ((await store.pos.sale(soldRow?.id ?? 0)) as unknown as { invoiceId: number })
      .invoiceId;
    // The customer pays 4,000 of the 5,200: 1,200 is still open.
    await finance
      .payment({
        kind: 'CUSTOMER_PAYMENT',
        moneyAccountId: cashBoxId,
        customerId: customer.id,
        amount: '4000',
        paidOn: businessDate(),
        allocations: [{ invoiceId, amount: '4000' }],
      })
      .expect(201);
    expect((await finance.balance(customer.id)).balance).toBe('1200.00');
    const cashBefore = await cash();

    const created = (
      await post({
        saleId: sale.saleId,
        mode: 'CREDIT',
        lines: [{ saleLineId: sale.lines[0]?.saleLineId, qty: '1' }],
      }).expect(201)
    ).body as ReturnJson;
    expect(created).toMatchObject({ returnedTotal: '2600.00', paymentId: null });
    // 1,200 closes the invoice; the other 1,400 is the customer's open credit, not paid out.
    expect(await finance.invoice(invoiceId)).toMatchObject({ openAmount: '0.00' });
    expect((await finance.balance(customer.id)).balance).toBe('-1400.00');
    expect(await cash()).toBe(cashBefore);
    const note = (
      await organiser
        .http()
        .get(`/api/v1/credit-notes/${created.creditNoteId}`)
        .set(bearer(actors.admin))
        .expect(200)
    ).body as { total: string; allocatedAmount: string };
    expect(note).toMatchObject({ total: '2600.00', allocatedAmount: '1200.00' });
    const run = await app.get(ArLedgerService).reconcile('MANUAL');
    expect(run.status).toBe('OK');
  });
});
