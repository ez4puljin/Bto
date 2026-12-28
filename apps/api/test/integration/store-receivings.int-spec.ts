import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { inTransaction } from '../../src/common/db/transaction';
import { ReceiptsService } from '../../src/modules/inventory';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import {
  expectReconciled,
  inventoryApi,
  postReceipt,
  type WarehouseJson,
} from '../harness/inventory';
import { partnersApi } from '../harness/partners';

interface LineJson {
  id: number;
  productId: number;
  productUnitId: number;
  enteredQty: string;
  qtyBase: string;
  unitPrice: string;
  amount: string;
  previous: { unitPrice: string; receiptNumber: string } | null;
  priceChanged: boolean;
}
interface ReceivingJson {
  id: number;
  status: string;
  supplierId: number;
  returnNote: string | null;
  hasPhoto: boolean;
  lineCount: number;
  totalAmount: string;
  receiptId: number | null;
  receiptNumber: string | null;
  priceChangedCount: number;
  lines: LineJson[];
}
interface ProblemJson {
  code: string;
}

/**
 * Store receivings (ADR-0272): a supermarket seller enters a supplier's delivery note (products by
 * unit, quantities, prices, a photo) and submits it; the floor organizer returns or approves it;
 * the approval posts a goods receipt of origin STORE into the store warehouse, and a price that
 * differs from the last receipt's is told to the price-alert holders. Nothing moves before that.
 */
describe('store receivings', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let seller: string;
  let organizer: string;
  let accountant: string;
  let outsider: string;
  let store: WarehouseJson;
  let otherStore: WarehouseJson;
  let supplier: number;
  let cola: ProductJson;
  let water: ProductJson;
  const http = () => request(app.getHttpServer());
  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;
  const box = (product: ProductJson) => unitOf(product, 'BOX').id;

  async function photo(token: string): Promise<number> {
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
    const issued = (
      await http()
        .post('/api/v1/files/presign')
        .set(bearer(token))
        .send({
          kind: 'inventory.receipt_note',
          contentType: 'image/jpeg',
          sizeBytes: bytes.length,
        })
        .expect(201)
    ).body as { fileId: number; uploadUrl: string };
    await http().put(issued.uploadUrl).set('Content-Type', 'image/jpeg').send(bytes).expect(204);
    return issued.fileId;
  }
  const create = (token: string, body: Record<string, unknown>) =>
    http().post('/api/v1/store-receivings').set(bearer(token)).set(idempotency()).send(body);
  const get = async (id: number, token = seller) =>
    (await http().get(`/api/v1/store-receivings/${id}`).set(bearer(token)).expect(200))
      .body as ReceivingJson;
  const putLine = (token: string, id: number, body: Record<string, unknown>) =>
    http().put(`/api/v1/store-receivings/${id}/lines`).set(bearer(token)).send(body);
  const step = (token: string, id: number, name: string, body: Record<string, unknown> = {}) =>
    http().post(`/api/v1/store-receivings/${id}/${name}`).set(bearer(token)).send(body);
  const onHand = async (warehouseId: number, productId: number) => {
    const { rows } = await sql.query<{ on_hand: string }>(
      `SELECT on_hand::text FROM warehouse_stock WHERE warehouse_id = $1 AND product_id = $2`,
      [warehouseId, productId],
    );
    return rows[0]?.on_hand ?? '0';
  };
  const alerts = async (kind = 'RECEIVING_PRICE') => {
    const { rows } = await sql.query<{ user_id: string; payload: { changeCount: number } }>(
      `SELECT user_id::text, payload FROM user_notifications WHERE kind = $1 ORDER BY id`,
      [kind],
    );
    return rows;
  };

  /** A submitted receiving of the store: the given lines and a photo. */
  async function submitted(lines: Record<string, unknown>[], token = seller): Promise<number> {
    const created = await create(token, { warehouseId: store.id, supplierId: supplier }).expect(
      201,
    );
    const id = (created.body as ReceivingJson).id;
    for (const line of lines) await putLine(token, id, line).expect(200);
    const notePhotoFileId = await photo(token);
    await http()
      .patch(`/api/v1/store-receivings/${id}`)
      .set(bearer(token))
      .send({ notePhotoFileId })
      .expect(200);
    await step(token, id, 'submit').expect(200);
    return id;
  }

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    store = await inventory.warehouse('SR1', 'STORE');
    otherStore = await inventory.warehouse('SR2', 'STORE');
    seller = (
      await login(app, await seedUser(app, { roles: ['POS_CASHIER'], warehouseIds: [store.id] }))
    ).accessToken;
    outsider = (
      await login(
        app,
        await seedUser(app, { roles: ['POS_CASHIER'], warehouseIds: [otherStore.id] }),
      )
    ).accessToken;
    accountant = (await login(app, await seedUser(app, { roles: ['ACCOUNTANT'] }))).accessToken;
    // The floor organizer: the approval right on a role of its own, scoped to the store.
    const role = await http()
      .post('/api/v1/roles')
      .set(bearer(admin))
      .send({
        name: 'Заалны зохион байгуулагч SR',
        permissions: ['inventory.store_receivings.approve'],
      })
      .expect(201);
    const person = await seedUser(app, { warehouseIds: [store.id] });
    await http()
      .patch(`/api/v1/users/${person.id}`)
      .set(bearer(admin))
      .send({ roleIds: [(role.body as { id: number }).id] })
      .expect(200);
    organizer = (await login(app, person)).accessToken;

    supplier = (await partnersApi(app, admin).supplier({ name: 'Хүлээн авалт Нийлүүлэгч' })).id;
    const catalog = catalogApi(app, admin);
    const category = await catalog.category('Ундаа SR');
    const boxUom = await catalog.uomId('BOX');
    const base = await catalog.uomId('PCS');
    const product = (sku: string, name: string) =>
      catalog.product({
        sku,
        name,
        categoryId: category,
        baseUomId: base,
        units: [{ uomId: boxUom, factorToBase: '12' }],
      });
    cola = await product('9020', 'Кола SR');
    water = await product('9021', 'Ус SR');
  });
  afterAll(async () => {
    await sql.end();
    await app.close();
  });

  it('a seller enters a note; nothing moves until the organizer approves it', async () => {
    const created = await create(seller, { warehouseId: store.id, supplierId: supplier }).expect(
      201,
    );
    const id = (created.body as ReceivingJson).id;
    expect((created.body as ReceivingJson).status).toBe('OPEN');

    await putLine(seller, id, { productUnitId: box(cola), qty: '2', unitPrice: '24000' }).expect(
      200,
    );
    await putLine(seller, id, { productUnitId: pcs(water), qty: '5', unitPrice: '800' }).expect(
      200,
    );
    // The same product again replaces its line.
    let detail = (
      await putLine(seller, id, { productUnitId: box(cola), qty: '3', unitPrice: '24000' }).expect(
        200,
      )
    ).body as ReceivingJson;
    expect(detail.lineCount).toBe(2);
    expect(detail.totalAmount).toBe('76000.00');
    const colaLine = detail.lines.find((line) => line.productId === cola.id);
    expect(colaLine?.qtyBase).toBe('36');
    // A seller sees no previous prices.
    expect(colaLine?.previous).toBeNull();

    // No photo: refused.
    const refused = await step(seller, id, 'submit').expect(422);
    expect((refused.body as ProblemJson).code).toBe('STORE_RECEIVING_PHOTO_MISSING');
    const notePhotoFileId = await photo(seller);
    await http()
      .patch(`/api/v1/store-receivings/${id}`)
      .set(bearer(seller))
      .send({ notePhotoFileId, supplierDocNo: 'P-77' })
      .expect(200);
    await step(seller, id, 'submit').expect(200);

    // Submitted: the seller can no longer change it; the organizer is warned of it.
    await putLine(seller, id, { productUnitId: pcs(water), qty: '6', unitPrice: '800' }).expect(
      403,
    );
    const counts = (
      await http().get('/api/v1/store-receivings/counts').set(bearer(organizer)).expect(200)
    ).body as { submitted: number };
    expect(counts.submitted).toBeGreaterThanOrEqual(1);
    expect(await onHand(store.id, cola.id)).toBe('0');

    // The seller cannot approve; the organizer returns it with a reason, the seller fixes it.
    await step(seller, id, 'approve').expect(403);
    await step(organizer, id, 'return', { reason: 'Усны тоо буруу' }).expect(200);
    detail = await get(id);
    expect(detail.status).toBe('OPEN');
    expect(detail.returnNote).toBe('Усны тоо буруу');
    await putLine(seller, id, { productUnitId: pcs(water), qty: '6', unitPrice: '800' }).expect(
      200,
    );
    await step(seller, id, 'submit').expect(200);

    const approved = (await step(organizer, id, 'approve').expect(200)).body as ReceivingJson;
    expect(approved.status).toBe('APPROVED');
    expect(approved.receiptNumber).toMatch(/^R-\d{8}-\d{4}$/);
    expect(await onHand(store.id, cola.id)).toBe('36.000');
    expect(await onHand(store.id, water.id)).toBe('6.000');

    const { rows } = await sql.query<{
      origin: string;
      origin_ref: string;
      status: string;
      costing_status: string;
      costed_by_poster: boolean;
      payable: string;
      note_total_amount: string;
      supplier_doc_no: string;
      warehouses: string[];
    }>(
      `SELECT r.origin, r.origin_ref, r.status, r.costing_status, r.note_total_amount::text,
              r.costed_by = r.posted_by AS costed_by_poster,
              (SELECT sum(i.open_amount)::text FROM fin.open_items i
                 JOIN fin.documents d ON d.id = i.document_id
                WHERE d.source_doc_type = 'GOODS_RECEIPT' AND d.source_doc_id = r.id::text
                  AND i.side = 'CREDIT') AS payable,
              r.supplier_doc_no,
              array(SELECT DISTINCT l.warehouse_id::text FROM goods_receipt_lines l
                     WHERE l.receipt_id = r.id) AS warehouses
         FROM goods_receipts r WHERE r.id = $1`,
      [approved.receiptId],
    );
    expect(rows[0]).toEqual({
      origin: 'STORE',
      origin_ref: `SR-${id}`,
      status: 'POSTED',
      // The organizer's approval confirms the prices too: the payable exists at once (ADR-0414).
      costing_status: 'COSTED',
      costed_by_poster: true,
      payable: '76800.00',
      note_total_amount: '76800.00',
      supplier_doc_no: 'P-77',
      warehouses: [String(store.id)],
    });
    // The first delivery has no previous price: nobody is told.
    expect(await alerts()).toHaveLength(0);
    // Approved: closed for everyone.
    await step(organizer, id, 'cancel').expect(409);
    await expectReconciled(app);
    // «Агуулахад буусан бараа» names the seller who scanned the goods in, not the organizer.
    const { rows: posted } = await sql.query<{ day: string; entered_by: string; poster: string }>(
      `SELECT r.effective_date::text AS day, l.entered_by, r.posted_by AS poster
         FROM goods_receipts r
         JOIN store_receivings s ON s.receipt_id = r.id
         JOIN store_receiving_lines l ON l.receiving_id = s.id
        WHERE r.id = $1 LIMIT 1`,
      [approved.receiptId],
    );
    const receipt = posted[0]!;
    expect(receipt.entered_by).not.toBe(receipt.poster);
    const listed = await http()
      .get('/api/v1/reports/received-products/receipts')
      .query({ from: receipt.day, to: receipt.day })
      .set(bearer(admin))
      .expect(200);
    const row = (listed.body.receipts as { id: number; receivers: { id: number }[] }[]).find(
      (item) => item.id === approved.receiptId,
    );
    expect(row?.receivers.map((item) => String(item.id))).toEqual([receipt.entered_by]);
  });

  it('a receipt matched before ADR-0414 is costed once, in the name of who matched it', async () => {
    // Such a receipt, made by hand: a keeper's receipt nobody costed, turned into a store's.
    const { body } = await http()
      .post('/api/v1/receipts')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        supplierId: supplier,
        lines: [
          {
            productUnitId: pcs(water),
            enteredQty: '4',
            docUnitPrice: '800',
            warehouseId: store.id,
          },
        ],
      })
      .expect(201);
    const { id, number } = body as { id: number; number: string };
    await postReceipt(app, admin, id);
    const receipts = app.get(ReceiptsService);
    await expect(
      inTransaction(app.get<Db>(DB), (tx) => receipts.costMatchedInTx(tx, id)),
    ).rejects.toMatchObject({ code: 'DOC_STATE_INVALID' });
    await sql.query(`UPDATE goods_receipts SET origin = 'STORE' WHERE id = $1`, [id]);
    expect(await receipts.uncostedStoreReceipts([number])).toEqual([id]);
    const done = await inTransaction(app.get<Db>(DB), (tx) => receipts.costMatchedInTx(tx, id));
    expect(done).toMatchObject({ number });
    expect(done.payable.toFixed(2)).toBe('3200.00');
    const { rows } = await sql.query<{ status: string; same: boolean }>(
      `SELECT costing_status AS status, costed_by = posted_by AS same FROM goods_receipts
        WHERE id = $1`,
      [id],
    );
    expect(rows[0]).toEqual({ status: 'COSTED', same: true });
    expect(await receipts.uncostedStoreReceipts([number])).toEqual([]);
    await expect(
      inTransaction(app.get<Db>(DB), (tx) => receipts.costMatchedInTx(tx, id)),
    ).rejects.toMatchObject({ code: 'DOC_STATE_INVALID' });
    await expectReconciled(app);
  });

  it('a changed price is shown to the organizer and told to the price-alert holders', async () => {
    const id = await submitted([
      { productUnitId: box(cola), qty: '1', unitPrice: '26400' },
      { productUnitId: pcs(water), qty: '2', unitPrice: '800' },
    ]);
    const review = await get(id, organizer);
    const colaLine = review.lines.find((line) => line.productId === cola.id);
    expect(colaLine?.previous?.unitPrice).toBe('24000.00');
    expect(colaLine?.priceChanged).toBe(true);
    expect(review.lines.find((line) => line.productId === water.id)?.priceChanged).toBe(false);
    expect(review.priceChangedCount).toBe(1);

    await step(organizer, id, 'approve').expect(200);
    const told = await alerts();
    // The accountant and the admin hold the price alert.
    expect(told.length).toBeGreaterThanOrEqual(2);
    expect(told[0]?.payload.changeCount).toBe(1);
    const inbox = (await http().get('/api/v1/me/notifications').set(bearer(accountant)).expect(200))
      .body as {
      data: { kind: string; receivingPrice?: { receivingId: number; changes: unknown[] } }[];
    };
    const mine = inbox.data.find((row) => row.kind === 'RECEIVING_PRICE');
    expect(mine?.receivingPrice?.receivingId).toBe(id);
    expect(mine?.receivingPrice?.changes).toHaveLength(1);
  });

  it('keeps another store’s seller out and lets one supplier bring several notes', async () => {
    await create(outsider, { warehouseId: store.id, supplierId: supplier }).expect(403);
    const first = await submitted([{ productUnitId: pcs(water), qty: '1', unitPrice: '800' }]);
    const second = await submitted([{ productUnitId: pcs(cola), qty: '1', unitPrice: '2200' }]);
    expect(second).not.toBe(first);
    await http().get(`/api/v1/store-receivings/${first}`).set(bearer(outsider)).expect(403);
    const list = (
      await http()
        .get('/api/v1/store-receivings')
        .query({ status: 'SUBMITTED', supplierId: supplier })
        .set(bearer(organizer))
        .expect(200)
    ).body as { data: { id: number }[] };
    expect(list.data.map((row) => row.id)).toEqual(expect.arrayContaining([first, second]));
    await step(organizer, first, 'cancel').expect(200);
    expect((await get(first)).status).toBe('CANCELLED');
  });
});
