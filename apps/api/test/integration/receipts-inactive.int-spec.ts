import type { NestExpressApplication } from '@nestjs/platform-express';
import { Decimal } from '@tugeel/shared/money';
import type { Client } from 'pg';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { inTransaction } from '../../src/common/db/transaction';
import { systemActor } from '../../src/modules/identity';
import {
  ReceiptsService,
  StockPostingService,
  StockQueryService,
} from '../../src/modules/inventory';
import { connectAs, createHttpApp, waitFor } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi, type WarehouseJson } from '../harness/inventory';
import { partnersApi } from '../harness/partners';

interface ReceiptJson {
  id: number;
  status: string;
  lines: { id: number; productId: number; enteredQty: string; qtyBase: string }[];
}

/**
 * No goods come in for an INACTIVE product (owner 2026-11-30, ADR-0258 #5): a line entered by hand
 * is refused, and so is the posting of a draft whose arrived line names one, with 409
 * `RECEIPT_PRODUCT_INACTIVE` naming the product; a draft that already holds one stays readable and
 * editable. The posting reads the products' status under a lock the deactivation's FOR UPDATE
 * waits for, so the two are serialized either way round.
 */
describe('goods receipts for inactive products', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let wh: WarehouseJson;
  let supplierId: number;
  let category: number;
  let pcsUom: number;
  const http = () => request(app.getHttpServer());

  const product = async (sku: string, name: string): Promise<ProductJson> => {
    const made = await catalogApi(app, admin).product({
      sku,
      name,
      categoryId: category,
      baseUomId: pcsUom,
    });
    await inventoryApi(app, admin).setHome(made.id, wh.id);
    return made;
  };
  const pcs = (item: ProductJson) => unitOf(item, 'PCS').id;
  const setStatus = (item: ProductJson, status: 'ACTIVE' | 'INACTIVE') =>
    http()
      .post('/api/v1/products/bulk/status')
      .set(bearer(admin))
      .set(idempotency())
      .send({ productIds: [item.id], status })
      .expect(200);
  const create = (lines: { productUnitId: number; enteredQty: string }[]) =>
    http()
      .post('/api/v1/receipts')
      .set(bearer(admin))
      .set(idempotency())
      .send({ supplierId, lines });
  const draft = async (item: ProductJson, qty: string): Promise<ReceiptJson> =>
    (await create([{ productUnitId: pcs(item), enteredQty: qty }]).expect(201)).body as ReceiptJson;
  /** Types the note's pieces from the lines (the amount stays 0: nothing is priced). */
  const noteTotals = async (id: number) => {
    const receipt = await app.get(ReceiptsService).get(id);
    await http()
      .patch(`/api/v1/receipts/${id}`)
      .set(bearer(admin))
      .send({ noteTotalQty: receipt.totals.qtyBase.toFixed(), noteTotalAmount: '0' })
      .expect(200);
  };
  const post = (id: number) =>
    http().post(`/api/v1/receipts/${id}/post`).set(bearer(admin)).set(idempotency());
  const onHand = async (item: ProductJson) =>
    (
      await sql.query<{ on_hand: string }>(
        `SELECT trim_scale(coalesce(sum(on_hand), 0))::text AS on_hand FROM warehouse_stock
          WHERE product_id = $1`,
        [item.id],
      )
    ).rows[0]?.on_hand;
  const statusOf = async (item: ProductJson) => (await catalogApi(app, admin).get(item.id)).status;
  const refusal = (item: ProductJson) => ({
    code: 'RECEIPT_PRODUCT_INACTIVE',
    params: { productId: item.id, sku: item.sku, name: item.name },
  });

  /** Sessions of this database waiting for a lock. */
  const lockWaiters = async () =>
    Number.parseInt(
      (
        await sql.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        )
      ).rows[0]?.n ?? '0',
      10,
    );
  const untilWaiting = () =>
    waitFor(async () => ((await lockWaiters()) >= 1 ? true : undefined), 10_000, 20);
  /** «Огт захиалахгүй», then «Идэвхгүй болгох» (ADR-0258 #5: refused while stock is on hand). */
  const deactivate = async (item: ProductJson) => {
    await http()
      .put(`/api/v1/procurement/reorder/never/${item.id}`)
      .set(bearer(admin))
      .send({ reason: 'Орлогын уралдаан' })
      .expect(204);
    return http()
      .post(`/api/v1/procurement/reorder/never/${item.id}/deactivate`)
      .set(bearer(admin))
      .then((response) => response);
  };

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    wh = await inventoryApi(app, admin).warehouse('WHI');
    supplierId = (await partnersApi(app, admin).supplier({ name: 'Идэвхгүй ХХК' })).id;
    const catalog = catalogApi(app, admin);
    category = await catalog.category('Идэвхгүй орлого');
    pcsUom = await catalog.uomId('PCS');
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  it('refuses a line entered by hand for an inactive product', async () => {
    const active = await product('9701', 'Орлого 01 идэвхтэй');
    const inactive = await product('9702', 'Орлого 02 идэвхгүй');
    await setStatus(inactive, 'INACTIVE');
    // On a new receipt …
    const created = await create([
      { productUnitId: pcs(active), enteredQty: '2' },
      { productUnitId: pcs(inactive), enteredQty: '3' },
    ]).expect(409);
    expect(created.body).toMatchObject(refusal(inactive));
    // … and added to a draft.
    const receipt = await draft(active, '2');
    const added = await http()
      .post(`/api/v1/receipts/${receipt.id}/lines`)
      .set(bearer(admin))
      .send({ productUnitId: pcs(inactive), enteredQty: '3' })
      .expect(409);
    expect(added.body).toMatchObject(refusal(inactive));
    expect((await app.get(ReceiptsService).get(receipt.id)).lines).toHaveLength(1);
    // Made active again, it is received as usual.
    await setStatus(inactive, 'ACTIVE');
    await http()
      .post(`/api/v1/receipts/${receipt.id}/lines`)
      .set(bearer(admin))
      .send({ productUnitId: pcs(inactive), enteredQty: '3' })
      .expect(201);
    await noteTotals(receipt.id);
    await post(receipt.id).expect(200);
    expect(await onHand(inactive)).toBe('3');
  });

  it('keeps a draft that holds an inactive product editable and refuses its posting', async () => {
    const active = await product('9703', 'Орлого 03 идэвхтэй');
    const later = await product('9704', 'Орлого 04 дараа нь идэвхгүй');
    const receipt = (
      await create([
        { productUnitId: pcs(active), enteredQty: '4' },
        { productUnitId: pcs(later), enteredQty: '5' },
      ]).expect(201)
    ).body as ReceiptJson;
    await setStatus(later, 'INACTIVE');
    // The draft is still read and its line still counted …
    const opened = (
      await http().get(`/api/v1/receipts/${receipt.id}`).set(bearer(admin)).expect(200)
    ).body as ReceiptJson;
    const laterLine = opened.lines.find((line) => line.productId === later.id);
    await http()
      .patch(`/api/v1/receipt-lines/${laterLine?.id}`)
      .set(bearer(admin))
      .send({ enteredQty: '6' })
      .expect(200);
    // … but it does not post.
    await noteTotals(receipt.id);
    const refused = await post(receipt.id).expect(409);
    expect(refused.body).toMatchObject(refusal(later));
    expect((await app.get(ReceiptsService).get(receipt.id)).status).toBe('DRAFT');
    expect(await onHand(active)).toBe('0');
    expect(await onHand(later)).toBe('0');
    // The line removed, the rest posts.
    await http().delete(`/api/v1/receipt-lines/${laterLine?.id}`).set(bearer(admin)).expect(200);
    await noteTotals(receipt.id);
    await post(receipt.id).expect(200);
    expect(await onHand(active)).toBe('4');
    expect(await onHand(later)).toBe('0');
  });

  it('takes an order’s expected line of an inactive product empty and posts it only as not arrived', async () => {
    const active = await product('9705', 'Орлого 05 идэвхтэй');
    const inactive = await product('9706', 'Орлого 06 захиалгад идэвхгүй');
    await setStatus(inactive, 'INACTIVE');
    // The purchase order's arrival makes the draft with what the order expects (ADR-0115).
    const id = await inTransaction(app.get<Db>(DB), (tx) =>
      app.get(ReceiptsService).createInTx(tx, systemActor('receipts-inactive-test'), {
        supplierId,
        origin: 'ORDER',
        originRef: 'PO-TEST',
        lines: [
          { productUnitId: pcs(active), enteredQty: new Decimal(0), expectedQty: new Decimal(2) },
          { productUnitId: pcs(inactive), enteredQty: new Decimal(0), expectedQty: new Decimal(3) },
        ],
      }),
    );
    const receipt = await app.get(ReceiptsService).get(id);
    const lineOf = (item: ProductJson) =>
      receipt.lines.find((line) => line.productId === item.id)?.id;
    const count = (lineId: number | undefined, qty: string) =>
      http()
        .patch(`/api/v1/receipt-lines/${lineId}`)
        .set(bearer(admin))
        .send({ enteredQty: qty })
        .expect(200);
    await count(lineOf(active), '2');
    await count(lineOf(inactive), '3');
    await noteTotals(id);
    expect((await post(id).expect(409)).body).toMatchObject(refusal(inactive));
    // «Ирээгүй»: the line brings nothing, so the receipt posts.
    await count(lineOf(inactive), '0');
    await noteTotals(id);
    await post(id).expect(200);
    expect(await onHand(active)).toBe('2');
    expect(await onHand(inactive)).toBe('0');
  });

  it('refuses a posting that comes while the product is being deactivated', async () => {
    const item = await product('9707', 'Орлого 07 уралдаан');
    const receipt = await draft(item, '5');
    await noteTotals(receipt.id);
    // The deactivation is held after it locked the product, just before it reads the balances.
    const stock = app.get(StockQueryService);
    const read = stock.balancesOf.bind(stock);
    let reached!: () => void;
    const atCheck = new Promise<void>((resolve) => (reached = resolve));
    let resume!: () => void;
    const held = new Promise<void>((resolve) => (resume = resolve));
    const spy = jest.spyOn(stock, 'balancesOf').mockImplementationOnce(async (ids) => {
      reached();
      await held;
      return read(ids);
    });
    try {
      const deactivation = deactivate(item);
      await atCheck;
      // The posting waits for the product row …
      const posting = post(receipt.id).then((response) => response);
      await untilWaiting();
      // … the deactivation sees nothing on hand and commits, and the posting then sees INACTIVE.
      resume();
      expect((await deactivation).status).toBe(204);
      const refused = await posting;
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject(refusal(item));
    } finally {
      spy.mockRestore();
    }
    expect(await statusOf(item)).toBe('INACTIVE');
    expect(await onHand(item)).toBe('0');
    expect((await app.get(ReceiptsService).get(receipt.id)).status).toBe('DRAFT');
  });

  it('refuses a deactivation that comes while the posting is in flight', async () => {
    const item = await product('9708', 'Орлого 08 уралдаан');
    const receipt = await draft(item, '7');
    await noteTotals(receipt.id);
    // The receipt's posting is held after its stock rows and ledger are written, before it commits.
    const postingService = app.get(StockPostingService);
    const write = postingService.post.bind(postingService);
    let wrote!: () => void;
    const written = new Promise<void>((resolve) => (wrote = resolve));
    let commit!: () => void;
    const gate = new Promise<void>((resolve) => (commit = resolve));
    const spy = jest.spyOn(postingService, 'post').mockImplementationOnce(async (...args) => {
      const result = await write(...args);
      wrote();
      await gate;
      return result;
    });
    try {
      const posting = post(receipt.id).then((response) => response);
      await written;
      // The deactivation waits for the posting's hold on the product …
      const deactivation = deactivate(item);
      await untilWaiting();
      // … and once the posting commits it sees the 7 and refuses.
      commit();
      expect((await posting).status).toBe(200);
      const refused = await deactivation;
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: 'PRODUCT_HAS_STOCK', params: { onHand: '7' } });
    } finally {
      spy.mockRestore();
    }
    expect(await statusOf(item)).toBe('ACTIVE');
    expect(await onHand(item)).toBe('7');
  });
});
