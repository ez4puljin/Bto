import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { financeApi, type InvoiceJson, type ProblemJson, salesFlow } from '../harness/finance';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled } from '../harness/inventory';
import { type CustomerJson, partnersApi } from '../harness/partners';

interface PartJson {
  warehouseId: number;
  status: string;
  creditNoteId: number | null;
  creditNoteNumber: string | null;
  amount: string;
  mayClose: boolean;
}

interface ReturnJson {
  id: number;
  status: string;
  invoiceId: number;
  invoiceNumber: string;
  amount: string;
  keeperErrorCount: number;
  closedAt: string | null;
  parts: PartJson[];
  lines: {
    id: number;
    invoiceLineId: number;
    warehouseId: number;
    qty: string;
    qtyReceived: string | null;
    keeperError: boolean;
  }[];
}

interface SaleJson {
  invoiceId: number;
  number: string;
  block: string | null;
  lines: {
    invoiceLineId: number;
    uomName: string;
    soldQty: string;
    soldUomName: string;
    factor: string;
    unitPrice: string;
    qty: string;
    returned: string;
    pending: string;
    available: string;
    warehouseId: number | null;
  }[];
}

/**
 * «Агуулахын буцаалт» (ADR-0351): the accountant records ONE return for a wholesale sale, whatever
 * warehouses its goods left from (nothing moves), marking the lines that are the keeper's own
 * mistake. Each warehouse's keeper sees and closes only their own part: confirms what arrived
 * (never more than recorded; the goods are in that warehouse's stock at once) or marks it not
 * arrived. The receivable falls once, when the last part is closed. A waiting return can be
 * cancelled; a sale older than a month or with an e-Barimt receipt is refused. Synthetic data only.
 */
describe('finance customer returns', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let accountant: string;
  let keeper: string;
  let otherKeeper: string;
  let flow: Awaited<ReturnType<typeof salesFlow>>;
  let other: Awaited<ReturnType<typeof salesFlow>>;
  let milk: ProductJson;
  let juice: ProductJson;
  let shop: CustomerJson;

  const http = () => request(app.getHttpServer());
  const record = (token: string, body: Record<string, unknown>) =>
    http().post('/api/v1/customer-returns').set(bearer(token)).set(idempotency()).send(body);
  const confirm = (
    token: string,
    id: number,
    warehouseId: number,
    lines: { lineId: number; qty: string }[],
  ) =>
    http()
      .post(`/api/v1/customer-returns/${id}/warehouses/${warehouseId}/confirm`)
      .set(bearer(token))
      .set(idempotency())
      .send({ lines });
  const notArrived = (token: string, id: number, warehouseId: number) =>
    http()
      .post(`/api/v1/customer-returns/${id}/warehouses/${warehouseId}/not-arrived`)
      .set(bearer(token))
      .set(idempotency())
      .send({});
  const cancel = (token: string, id: number) =>
    http().post(`/api/v1/customer-returns/${id}/cancel`).set(bearer(token)).send({});
  const read = async (token: string, id: number): Promise<ReturnJson> =>
    (await http().get(`/api/v1/customer-returns/${id}`).set(bearer(token)).expect(200))
      .body as ReturnJson;
  const listIds = async (token: string, query: Record<string, string>): Promise<number[]> =>
    (
      (await http().get('/api/v1/customer-returns').query(query).set(bearer(token)).expect(200))
        .body as { data: { id: number }[] }
    ).data.map((row) => row.id);
  const saleOf = async (query: Record<string, unknown>): Promise<SaleJson> =>
    (
      await http()
        .get('/api/v1/customer-returns/sale')
        .query(query)
        .set(bearer(accountant))
        .expect(200)
    ).body as SaleJson;
  /** What can be sold of a product in a warehouse: the places the till and the orders take from. */
  const sellable = async (productId: number, warehouseId: number): Promise<string> =>
    (
      await sql.query<{ qty: string }>(
        `SELECT coalesce(sum(bs.on_hand), 0)::numeric(18,3)::text AS qty
           FROM bin_stock bs JOIN bins b ON b.id = bs.bin_id
          WHERE bs.product_id = $1 AND b.warehouse_id = $2
            AND b.type IN ('STORAGE', 'PICKING', 'SALESFLOOR')`,
        [productId, warehouseId],
      )
    ).rows[0]?.qty ?? '0.000';
  const sellFor = async (
    lines: { product: ProductJson; qty: string }[],
    from = flow,
  ): Promise<InvoiceJson> => {
    const draft = await from.draft(
      shop.id,
      lines.map((line) => ({ productUnitId: from.pcs(line.product), qty: line.qty })),
    );
    await from.sell(draft.id);
    const invoice = await financeApi(app, accountant).invoiceOfOrder(draft.id);
    if (!invoice) throw new Error('no invoice');
    return invoice;
  };
  const lineOf = (invoice: InvoiceJson, product = milk) => {
    const line = invoice.lines?.find((entry) => entry.productId === product.id);
    if (!line) throw new Error('no line');
    return line;
  };
  const partOf = (row: ReturnJson, warehouseId: number): PartJson => {
    const part = row.parts.find((entry) => entry.warehouseId === warehouseId);
    if (!part) throw new Error(`no part of warehouse ${warehouseId}`);
    return part;
  };
  const returnLine = (row: ReturnJson, invoiceLineId: number) => {
    const line = row.lines.find((entry) => entry.invoiceLineId === invoiceLineId);
    if (!line) throw new Error('no return line');
    return line;
  };
  /** A sale of milk (the first warehouse) and juice (the second), and a return of both. */
  const twoWarehouseReturn = async (milkQty: string, juiceQty: string) => {
    const invoice = await sellFor([
      { product: milk, qty: '10' },
      { product: juice, qty: '6' },
    ]);
    const milkLine = lineOf(invoice, milk);
    const juiceLine = lineOf(invoice, juice);
    const recorded = (
      await record(accountant, {
        invoiceId: invoice.id,
        reason: 'Буруу бараа ачсан',
        lines: [
          { invoiceLineId: milkLine.id, qty: milkQty, keeperError: true },
          { invoiceLineId: juiceLine.id, qty: juiceQty },
        ],
      }).expect(201)
    ).body as ReturnJson;
    return { invoice, milkLine, juiceLine, recorded };
  };

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    accountant = (await login(app, await seedUser(app, { roles: ['ACCOUNTANT'] }))).accessToken;
    flow = await salesFlow(app, admin, 'CR');
    other = await salesFlow(app, admin, 'CS');
    keeper = (
      await login(app, await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [flow.wh.id] }))
    ).accessToken;
    otherKeeper = (
      await login(app, await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [other.wh.id] }))
    ).accessToken;
    milk = await flow.product('8451', 'Сүү', '1000', '100');
    juice = await other.product('8461', 'Жүүс', '2000', '50');
    shop = await partnersApi(app, admin).customer({ name: 'Агуулахын буцаалтын дэлгүүр' });
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  it('records a return that moves nothing, then the keeper confirms what arrived', async () => {
    const finance = financeApi(app, accountant);
    const invoice = await sellFor([{ product: milk, qty: '10' }]);
    const line = lineOf(invoice);
    const before = await sellable(milk.id, flow.wh.id);
    // The sale is found by its own number and by its order's.
    expect((await saleOf({ number: invoice.number })).invoiceId).toBe(invoice.id);
    expect((await saleOf({ number: invoice.orderNumber })).invoiceId).toBe(invoice.id);

    // The keeper does not record; the accountant does.
    await record(keeper, {
      invoiceId: invoice.id,
      reason: 'Гэмтэлтэй',
      lines: [{ invoiceLineId: line.id, qty: '4' }],
    }).expect(403);
    const pending = (
      await record(accountant, {
        invoiceId: invoice.id,
        reason: 'Гэмтэлтэй',
        lines: [{ invoiceLineId: line.id, qty: '4' }],
      }).expect(201)
    ).body as ReturnJson;
    expect(pending).toMatchObject({
      status: 'PENDING',
      invoiceId: invoice.id,
      amount: '4000.00',
      keeperErrorCount: 0,
    });
    expect(pending.parts).toMatchObject([
      { warehouseId: flow.wh.id, status: 'PENDING', creditNoteId: null, mayClose: false },
    ]);
    // Nothing moved: the stock and the receivable are as the sale left them.
    expect(await sellable(milk.id, flow.wh.id)).toBe(before);
    expect(await finance.invoice(invoice.id)).toMatchObject({ openAmount: '10000.00' });
    expect((await saleOf({ invoiceId: invoice.id })).lines[0]).toMatchObject({
      qty: '10',
      returned: '0',
      pending: '4',
      available: '6',
    });
    // What waits counts: no more than the rest can be recorded.
    const over = (
      await record(accountant, {
        invoiceId: invoice.id,
        reason: 'Дахиад',
        lines: [{ invoiceLineId: line.id, qty: '7' }],
      }).expect(422)
    ).body as ProblemJson;
    expect(over.code).toBe('VALIDATION_FAILED');

    const own = returnLine(pending, line.id);
    // The keeper sees that the part is theirs to close.
    expect(partOf(await read(keeper, pending.id), flow.wh.id).mayClose).toBe(true);
    // The accountant does not confirm; the keeper never confirms more than recorded, and a part
    // of which nothing came is marked not arrived instead.
    await confirm(accountant, pending.id, flow.wh.id, []).expect(403);
    await confirm(keeper, pending.id, flow.wh.id, [{ lineId: own.id, qty: '5' }]).expect(422);
    await confirm(keeper, pending.id, flow.wh.id, [{ lineId: own.id, qty: '0' }]).expect(422);
    const confirmed = (
      await confirm(keeper, pending.id, flow.wh.id, [{ lineId: own.id, qty: '3' }]).expect(200)
    ).body as ReturnJson;
    // The only warehouse answered: the return is closed and the receivable fell.
    expect(confirmed).toMatchObject({ status: 'CONFIRMED', amount: '3000.00' });
    expect(confirmed.closedAt).not.toBeNull();
    const part = partOf(confirmed, flow.wh.id);
    expect(part).toMatchObject({
      status: 'CONFIRMED',
      creditNoteNumber: expect.stringMatching(/^К-/),
    });
    expect(confirmed.lines[0]).toMatchObject({ qty: '4', qtyReceived: '3' });
    // The goods are back in the warehouse's stock that can be sold.
    expect(Number(await sellable(milk.id, flow.wh.id))).toBe(Number(before) + 3);
    const movements = await sql.query<{ movement_type: string; qty_base: string }>(
      `SELECT movement_type, qty_base::text FROM stock_ledger WHERE doc_type = 'CN' AND doc_id = $1`,
      [part.creditNoteId],
    );
    expect(movements.rows).toEqual([{ movement_type: 'RETURN_IN', qty_base: '3.000' }]);
    const after = await finance.invoice(invoice.id);
    expect(after).toMatchObject({ openAmount: '7000.00' });
    expect(after.lines?.[0]?.returnedBase).toBe('3');
    // Closed once: neither again nor cancelled.
    const again = (await confirm(keeper, pending.id, flow.wh.id, []).expect(409))
      .body as ProblemJson;
    expect(again.code).toBe('DOC_STATE_INVALID');
    await cancel(accountant, pending.id).expect(409);
  });

  it('cancels a waiting return and frees its quantity', async () => {
    const invoice = await sellFor([{ product: milk, qty: '5' }]);
    const line = lineOf(invoice);
    const before = await sellable(milk.id, flow.wh.id);
    const pending = (
      await record(accountant, {
        invoiceId: invoice.id,
        reason: 'Андуурсан',
        lines: [{ invoiceLineId: line.id, qty: '5' }],
      }).expect(201)
    ).body as ReturnJson;
    await cancel(keeper, pending.id).expect(403);
    const cancelled = (await cancel(accountant, pending.id).expect(200)).body as ReturnJson;
    expect(cancelled.status).toBe('CANCELLED');
    expect(await sellable(milk.id, flow.wh.id)).toBe(before);
    expect((await saleOf({ invoiceId: invoice.id })).lines[0]).toMatchObject({
      pending: '0',
      available: '5',
    });
    await confirm(keeper, pending.id, flow.wh.id, []).expect(409);
  });

  it('one return of two warehouses: each keeper closes their own part, the receivable falls once', async () => {
    const finance = financeApi(app, accountant);
    const { invoice, milkLine, juiceLine, recorded } = await twoWarehouseReturn('4', '3');
    const total = (await finance.invoice(invoice.id)).openAmount;
    expect(total).toBe('22000.00');
    expect(recorded).toMatchObject({ status: 'PENDING', amount: '10000.00', keeperErrorCount: 1 });
    expect(recorded.parts.map((part) => part.warehouseId).sort()).toEqual(
      [flow.wh.id, other.wh.id].sort(),
    );

    // A keeper reads only their own warehouse's part and lines.
    const mine = await read(keeper, recorded.id);
    expect(mine.parts).toMatchObject([{ warehouseId: flow.wh.id, mayClose: true }]);
    expect(mine.lines.map((line) => line.invoiceLineId)).toEqual([milkLine.id]);
    expect(mine).toMatchObject({ amount: '4000.00', keeperErrorCount: 1 });
    const theirs = await read(otherKeeper, recorded.id);
    expect(theirs.lines.map((line) => line.invoiceLineId)).toEqual([juiceLine.id]);
    expect(theirs.keeperErrorCount).toBe(0);
    // «Нярвын алдаа» filters the returns that have such a line among what the reader sees.
    expect(await listIds(accountant, { keeperError: 'true' })).toContain(recorded.id);
    expect(await listIds(keeper, { keeperError: 'true' })).toContain(recorded.id);
    expect(await listIds(otherKeeper, { keeperError: 'true' })).not.toContain(recorded.id);
    // Nobody closes another warehouse's part, nor with its lines.
    await confirm(keeper, recorded.id, other.wh.id, []).expect(403);
    await confirm(keeper, recorded.id, flow.wh.id, [
      { lineId: returnLine(recorded, juiceLine.id).id, qty: '1' },
    ]).expect(422);

    // The first warehouse confirms: its goods are in at once, the receivable has not moved.
    const milkBefore = await sellable(milk.id, flow.wh.id);
    const juiceBefore = await sellable(juice.id, other.wh.id);
    const partial = (await confirm(keeper, recorded.id, flow.wh.id, []).expect(200))
      .body as ReturnJson;
    expect(partial.status).toBe('PARTIAL');
    expect(Number(await sellable(milk.id, flow.wh.id))).toBe(Number(milkBefore) + 4);
    expect(await sellable(juice.id, other.wh.id)).toBe(juiceBefore);
    expect((await finance.invoice(invoice.id)).openAmount).toBe(total);
    const whole = await read(accountant, recorded.id);
    expect(partOf(whole, flow.wh.id).status).toBe('CONFIRMED');
    expect(partOf(whole, other.wh.id).status).toBe('PENDING');
    // It still waits for the accountant and the second keeper, no longer for the first.
    expect(await listIds(accountant, { filter: 'WAITING' })).toContain(recorded.id);
    expect(await listIds(accountant, { filter: 'PARTIAL' })).toContain(recorded.id);
    expect(await listIds(otherKeeper, { filter: 'WAITING' })).toContain(recorded.id);
    expect(await listIds(keeper, { filter: 'WAITING' })).not.toContain(recorded.id);
    // Once a keeper has answered the accountant no longer cancels.
    await cancel(accountant, recorded.id).expect(409);
    // What the first warehouse took back is returned; the second's line still waits.
    const sale = await saleOf({ invoiceId: invoice.id });
    expect(sale.lines.find((line) => line.invoiceLineId === milkLine.id)).toMatchObject({
      returned: '4',
      pending: '0',
    });
    expect(sale.lines.find((line) => line.invoiceLineId === juiceLine.id)).toMatchObject({
      returned: '0',
      pending: '3',
    });

    // The second warehouse received less: the return closes and the receivable falls once, by
    // everything received (4 x 1000 + 2 x 2000).
    const closed = (
      await confirm(otherKeeper, recorded.id, other.wh.id, [
        { lineId: returnLine(recorded, juiceLine.id).id, qty: '2' },
      ]).expect(200)
    ).body as ReturnJson;
    expect(closed.status).toBe('CONFIRMED');
    expect(Number(await sellable(juice.id, other.wh.id))).toBe(Number(juiceBefore) + 2);
    expect((await finance.invoice(invoice.id)).openAmount).toBe('14000.00');
    expect(await read(accountant, recorded.id)).toMatchObject({
      status: 'CONFIRMED',
      amount: '8000.00',
    });
    expect(await listIds(accountant, { filter: 'WAITING' })).not.toContain(recorded.id);
    expect(await listIds(accountant, { filter: 'CONFIRMED' })).toContain(recorded.id);
  });

  it('a warehouse where nothing came is closed as not arrived', async () => {
    const finance = financeApi(app, accountant);
    const { invoice, milkLine, juiceLine, recorded } = await twoWarehouseReturn('2', '1');
    const milkBefore = await sellable(milk.id, flow.wh.id);
    // The accountant does not close a part; the keeper of the warehouse does.
    await notArrived(accountant, recorded.id, flow.wh.id).expect(403);
    await notArrived(otherKeeper, recorded.id, flow.wh.id).expect(403);
    const partial = (await notArrived(keeper, recorded.id, flow.wh.id).expect(200))
      .body as ReturnJson;
    expect(partial.status).toBe('PARTIAL');
    expect(partOf(partial, flow.wh.id)).toMatchObject({ status: 'NOT_ARRIVED', amount: '0.00' });
    expect(await sellable(milk.id, flow.wh.id)).toBe(milkBefore);
    await notArrived(keeper, recorded.id, flow.wh.id).expect(409);
    // The other warehouse received its goods: the receivable falls by those alone.
    await confirm(otherKeeper, recorded.id, other.wh.id, []).expect(200);
    expect(await read(accountant, recorded.id)).toMatchObject({
      status: 'CONFIRMED',
      amount: '2000.00',
    });
    expect((await finance.invoice(invoice.id)).openAmount).toBe('20000.00');
    // What did not come may be recorded again.
    expect(
      (await saleOf({ invoiceId: invoice.id })).lines.find(
        (line) => line.invoiceLineId === milkLine.id,
      ),
    ).toMatchObject({ returned: '0', pending: '0', available: '10' });

    // Nothing came anywhere: the return closes as not arrived and nothing moves.
    const none = (
      await record(accountant, {
        invoiceId: invoice.id,
        reason: 'Ирээгүй',
        lines: [
          { invoiceLineId: milkLine.id, qty: '1' },
          { invoiceLineId: juiceLine.id, qty: '1' },
        ],
      }).expect(201)
    ).body as ReturnJson;
    await notArrived(keeper, none.id, flow.wh.id).expect(200);
    const closed = (await notArrived(otherKeeper, none.id, other.wh.id).expect(200))
      .body as ReturnJson;
    expect(closed.status).toBe('NOT_ARRIVED');
    expect((await finance.invoice(invoice.id)).openAmount).toBe('20000.00');
    expect(await listIds(accountant, { filter: 'NOT_ARRIVED' })).toContain(none.id);
  });

  it('refuses a sale older than a month', async () => {
    const invoice = await sellFor([{ product: milk, qty: '2' }]);
    const line = lineOf(invoice);
    await connectAs('migrator').then(async (owner) => {
      await owner.query(
        `UPDATE invoices SET invoice_date = invoice_date - 40, due_date = due_date - 40 WHERE id = $1`,
        [invoice.id],
      );
      await owner.end();
    });
    expect((await saleOf({ invoiceId: invoice.id })).block).toBe('WINDOW');
    await record(accountant, {
      invoiceId: invoice.id,
      reason: 'Хоцорсон',
      lines: [{ invoiceLineId: line.id, qty: '1' }],
    }).expect(422);
  });

  it('refuses a sale that has an e-Barimt receipt', async () => {
    const withReceipt = await salesFlow(app, admin, 'CE', { ebarimt: true });
    const yoghurt = await withReceipt.product('8452', 'Тараг', '1000', '100');
    const invoice = await sellFor([{ product: yoghurt, qty: '2' }], withReceipt);
    const line = lineOf(invoice, yoghurt);
    expect((await saleOf({ invoiceId: invoice.id })).block).toBe('EBARIMT');
    await record(accountant, {
      invoiceId: invoice.id,
      reason: 'Баримттай',
      lines: [{ invoiceLineId: line.id, qty: '1' }],
    }).expect(422);
  });

  it('a line sold by the box comes back in pieces', async () => {
    const finance = financeApi(app, accountant);
    const catalog = catalogApi(app, admin);
    const boxUom = await catalog.uomId('BOX');
    await http()
      .post(`/api/v1/products/${milk.id}/units`)
      .set(bearer(admin))
      .send({ uomId: boxUom, factorToBase: '12' })
      .expect(201);
    const boxed = await catalog.get(milk.id);
    const draft = await flow.draft(shop.id, [{ productUnitId: unitOf(boxed, 'BOX').id, qty: '2' }]);
    await flow.sell(draft.id);
    const invoice = await finance.invoiceOfOrder(draft.id);
    if (!invoice) throw new Error('no invoice');
    const line = lineOf(invoice);
    // Two boxes of twelve at 1000 a piece.
    expect(invoice.total).toBe('24000.00');
    const before = await sellable(milk.id, flow.wh.id);

    // The sale is offered in pieces: 24 of them, at the price of one.
    expect((await saleOf({ invoiceId: invoice.id })).lines[0]).toMatchObject({
      qty: '24',
      available: '24',
      soldQty: '2',
      soldUomName: expect.any(String),
      uomName: expect.any(String),
      factor: '12',
      unitPrice: '1000.00',
    });
    // The box is how it was sold, the piece is what a return counts in.
    const offered = (await saleOf({ invoiceId: invoice.id })).lines[0];
    expect(offered?.soldUomName).not.toBe(offered?.uomName);
    // More pieces than were sold are refused; five single pieces are recorded.
    await record(accountant, {
      invoiceId: invoice.id,
      reason: 'Хайрцаг дотроос гэмтэлтэй',
      lines: [{ invoiceLineId: line.id, qty: '25' }],
    }).expect(422);
    const pending = (
      await record(accountant, {
        invoiceId: invoice.id,
        reason: 'Хайрцаг дотроос гэмтэлтэй',
        lines: [{ invoiceLineId: line.id, qty: '5' }],
      }).expect(201)
    ).body as ReturnJson;
    expect(pending).toMatchObject({ status: 'PENDING', amount: '5000.00' });
    expect((await saleOf({ invoiceId: invoice.id })).lines[0]).toMatchObject({
      pending: '5',
      available: '19',
    });

    // Four pieces arrived: four pieces are in stock and the receivable falls by their money.
    const own = returnLine(pending, line.id);
    const confirmed = (
      await confirm(keeper, pending.id, flow.wh.id, [{ lineId: own.id, qty: '4' }]).expect(200)
    ).body as ReturnJson;
    expect(confirmed).toMatchObject({ status: 'CONFIRMED', amount: '4000.00' });
    expect(returnLine(confirmed, line.id)).toMatchObject({ qty: '5', qtyReceived: '4' });
    expect(Number(await sellable(milk.id, flow.wh.id)) - Number(before)).toBe(4);
    expect(await finance.invoice(invoice.id)).toMatchObject({ openAmount: '20000.00' });
    expect((await saleOf({ invoiceId: invoice.id })).lines[0]).toMatchObject({
      returned: '4',
      pending: '0',
      available: '20',
    });

    // The rest of the sale, twenty pieces, comes back whole: nothing is left of the receivable.
    const rest = (
      await record(accountant, {
        invoiceId: invoice.id,
        reason: 'Үлдсэн нь',
        lines: [{ invoiceLineId: line.id, qty: '20' }],
      }).expect(201)
    ).body as ReturnJson;
    await confirm(keeper, rest.id, flow.wh.id, []).expect(200);
    expect(await finance.invoice(invoice.id)).toMatchObject({ openAmount: '0.00' });
  });
});
