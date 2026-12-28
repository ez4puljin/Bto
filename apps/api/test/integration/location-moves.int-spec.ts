import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi, type WarehouseJson } from '../harness/inventory';

interface MoveLineJson {
  id: number;
  productId: number;
  sourceWarehouseId: number;
  destWarehouseId: number;
  qty: string;
  sentQty: string | null;
  receivedQty: string | null;
  mismatch: boolean;
  transferId: number | null;
}
interface SignoffJson {
  warehouseId: number;
  side: 'SOURCE' | 'DEST';
  confirmedAt: string | null;
  mine: boolean;
}
interface MoveJson {
  id: number;
  number: string | null;
  status: string;
  stage: string;
  sources: { confirmed: number; total: number };
  dests: { confirmed: number; total: number };
  postedAt: string | null;
  cancelledByName: string | null;
  cancelReason: string | null;
  canCancel: boolean;
  lines: MoveLineJson[];
  signoffs: SignoffJson[];
}

/**
 * «Хөдөлгөөн» (ADR-0371, owner 2026-12-16): lines with their own routes, confirmed by the keeper
 * of each source and the sellers of each destination in any order; a differing number takes the
 * other side's confirmation back; the stock moves only when every location agrees.
 */
describe('location moves', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let keeper: string;
  let clerk1: string;
  let clerk2: string;
  let wh1: WarehouseJson;
  let wh2: WarehouseJson;
  let store1: WarehouseJson;
  let store2: WarehouseJson;
  let cola: ProductJson;
  let water: ProductJson;
  const http = () => request(app.getHttpServer());
  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;

  const stockOf = async (warehouseId: number, productId: number) => {
    const { rows } = await sql.query<{ on_hand: string }>(
      `SELECT on_hand::text FROM warehouse_stock WHERE warehouse_id = $1 AND product_id = $2`,
      [warehouseId, productId],
    );
    return rows[0]?.on_hand ?? '0';
  };
  const binQty = async (binId: number, productId: number) => {
    const { rows } = await sql.query<{ on_hand: string }>(
      `SELECT on_hand::text FROM bin_stock WHERE bin_id = $1 AND product_id = $2`,
      [binId, productId],
    );
    return rows[0]?.on_hand ?? '0';
  };
  const stock = async (warehouseId: number, bin: number, product: ProductJson, qty: string) => {
    const created = await http()
      .post('/api/v1/adjustments')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        warehouseId,
        reason: 'SURPLUS',
        lines: [{ productUnitId: pcs(product), enteredQty: qty, binId: bin, unitCost: '1000' }],
      })
      .expect(201);
    const id = (created.body as { id: number }).id;
    await http().post(`/api/v1/adjustments/${id}/submit`).set(bearer(admin)).expect(200);
    await http()
      .post(`/api/v1/adjustments/${id}/post`)
      .set(bearer(admin))
      .set(idempotency())
      .send({})
      .expect(200);
  };
  const confirm = (
    token: string,
    move: MoveJson,
    warehouseId: number,
    side: 'SOURCE' | 'DEST',
    qty: (line: MoveLineJson) => string,
  ) =>
    http()
      .post(`/api/v1/location-moves/${move.id}/confirm`)
      .set(bearer(token))
      .set(idempotency())
      .send({
        warehouseId,
        side,
        lines: move.lines
          .filter((line) =>
            side === 'SOURCE'
              ? line.sourceWarehouseId === warehouseId
              : line.destWarehouseId === warehouseId,
          )
          .map((line) => ({ lineId: line.id, qty: qty(line) })),
      });
  const signoff = (move: MoveJson, warehouseId: number, side: 'SOURCE' | 'DEST') =>
    move.signoffs.find((row) => row.warehouseId === warehouseId && row.side === side);

  let colaBin: number;
  let waterBin: number;

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    wh1 = await inventory.warehouse('MV-WH1');
    wh2 = await inventory.warehouse('MV-WH2');
    store1 = await inventory.warehouse('MV-ST1', 'STORE');
    store2 = await inventory.warehouse('MV-ST2', 'STORE');
    keeper = (
      await login(app, await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [wh1.id] }))
    ).accessToken;
    clerk1 = (
      await login(app, await seedUser(app, { roles: ['POS_CASHIER'], warehouseIds: [store1.id] }))
    ).accessToken;
    clerk2 = (
      await login(app, await seedUser(app, { roles: ['POS_CASHIER'], warehouseIds: [store2.id] }))
    ).accessToken;
    colaBin = (await inventory.bin(wh1.id, 'M-01-01')).id;
    waterBin = (await inventory.bin(wh1.id, 'M-02-01')).id;

    const catalog = catalogApi(app, admin);
    const category = await catalog.category('Ундаа MV');
    const boxUom = await catalog.uomId('BOX');
    const base = await catalog.uomId('PCS');
    const product = (sku: string, name: string) =>
      catalog.product({
        sku,
        name,
        categoryId: category,
        baseUomId: base,
        units: [{ uomId: boxUom, factorToBase: '24' }],
      });
    cola = await product('910', 'Кола MV');
    water = await product('911', 'Ус MV');
    await inventory.setHome(cola.id, wh1.id);
    await inventory.setHome(water.id, wh1.id);
    // Cola has a fixed shelf; water has none and leaves from the shelf holding the most.
    await http()
      .put('/api/v1/product-locations')
      .set(bearer(admin))
      .send({ warehouseId: wh1.id, productId: cola.id, defaultBinId: colaBin })
      .expect(200);
    await stock(wh1.id, colaBin, cola, '480');
    await stock(wh1.id, waterBin, water, '24');
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  it('moves the stock only when both sides of every location agree', async () => {
    const created = await http()
      .post('/api/v1/location-moves')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        lines: [
          { productId: cola.id, sourceWarehouseId: wh1.id, destWarehouseId: store1.id, qty: '24' },
          { productId: cola.id, sourceWarehouseId: wh1.id, destWarehouseId: store2.id, qty: '12' },
        ],
      })
      .expect(201);
    let move = created.body as MoveJson;
    expect(move.status).toBe('DRAFT');
    move = (
      await http()
        .post(`/api/v1/location-moves/${move.id}/lines`)
        .set(bearer(admin))
        .send({
          productId: water.id,
          sourceWarehouseId: wh1.id,
          destWarehouseId: store1.id,
          qty: '6',
        })
        .expect(200)
    ).body as MoveJson;
    expect(move.lines).toHaveLength(3);

    move = (
      await http().post(`/api/v1/location-moves/${move.id}/send`).set(bearer(admin)).expect(200)
    ).body as MoveJson;
    expect(move.status).toBe('SENT');
    expect(move.stage).toBe('SENT');
    expect(move.number).toMatch(/^MV-\d{4}-\d{6}$/);
    expect(move.sources).toEqual({ confirmed: 0, total: 1 });
    expect(move.dests).toEqual({ confirmed: 0, total: 2 });

    // The receiving side may confirm before the sender.
    move = (await confirm(clerk1, move, store1.id, 'DEST', (line) => line.qty).expect(200))
      .body as MoveJson;
    expect(move.stage).toBe('SOURCES');
    expect(signoff(move, store1.id, 'DEST')?.confirmedAt).not.toBeNull();

    // A clerk cannot confirm for the warehouse.
    await confirm(clerk1, move, wh1.id, 'SOURCE', (line) => line.qty).expect(403);

    // The keeper sent 5 water, not 6: store1's confirmation is taken back.
    move = (
      await confirm(keeper, move, wh1.id, 'SOURCE', (line) =>
        line.productId === water.id ? '5' : line.qty,
      ).expect(200)
    ).body as MoveJson;
    expect(move.status).toBe('SENT');
    expect(signoff(move, wh1.id, 'SOURCE')?.confirmedAt).not.toBeNull();
    expect(signoff(move, store1.id, 'DEST')?.confirmedAt).toBeNull();
    expect(move.lines.find((line) => line.productId === water.id)?.mismatch).toBe(true);
    expect(move.stage).toBe('DESTS');

    move = (await confirm(clerk2, move, store2.id, 'DEST', (line) => line.qty).expect(200))
      .body as MoveJson;
    expect(move.status).toBe('SENT');
    expect(await stockOf(wh1.id, cola.id)).toBe('480.000');

    // Store1 counts again and agrees: every location has confirmed, the stock moves.
    move = (
      await confirm(clerk1, move, store1.id, 'DEST', (line) =>
        line.productId === water.id ? '5' : line.qty,
      ).expect(200)
    ).body as MoveJson;
    expect(move.status).toBe('POSTED');
    expect(move.stage).toBe('POSTED');
    expect(move.lines.every((line) => line.transferId !== null)).toBe(true);
    expect(new Set(move.lines.map((line) => line.transferId)).size).toBe(2);
    expect(await stockOf(wh1.id, cola.id)).toBe('444.000');
    expect(await stockOf(store1.id, cola.id)).toBe('24.000');
    expect(await stockOf(store2.id, cola.id)).toBe('12.000');
    expect(await stockOf(store1.id, water.id)).toBe('5.000');
    expect(await binQty(colaBin, cola.id)).toBe('444.000');
    expect(await binQty(waterBin, water.id)).toBe('19.000');

    // A posted move is closed.
    await confirm(clerk1, move, store1.id, 'DEST', (line) => line.qty).expect(409);
  });

  /** A move of one line, sent and confirmed by the admin for both sides. */
  const posted = async (line: {
    productId: number;
    sourceWarehouseId: number;
    destWarehouseId: number;
    qty: string;
  }) => {
    const draft = (
      await http()
        .post('/api/v1/location-moves')
        .set(bearer(admin))
        .set(idempotency())
        .send({ lines: [line] })
        .expect(201)
    ).body as MoveJson;
    const sent = (
      await http().post(`/api/v1/location-moves/${draft.id}/send`).set(bearer(admin)).expect(200)
    ).body as MoveJson;
    await confirm(admin, sent, line.sourceWarehouseId, 'SOURCE', (row) => row.qty).expect(200);
    const done = (
      await confirm(admin, sent, line.destWarehouseId, 'DEST', (row) => row.qty).expect(200)
    ).body as MoveJson;
    expect(done.status).toBe('POSTED');
    return done;
  };
  const cancel = (token: string, id: number, body: { reason?: string }) =>
    http().post(`/api/v1/location-moves/${id}/cancel`).set(bearer(token)).send(body);

  it('sends the goods of a cancelled posted move back, once, with the reason kept', async () => {
    const before = [await stockOf(wh1.id, cola.id), await stockOf(store1.id, cola.id)];
    const shelf = await binQty(colaBin, cola.id);
    const move = await posted({
      productId: cola.id,
      sourceWarehouseId: wh1.id,
      destWarehouseId: store1.id,
      qty: '60',
    });
    expect(await stockOf(store1.id, cola.id)).not.toBe(before[1]);

    // No reason, no cancelling; and one side alone never undoes what both confirmed.
    await cancel(admin, move.id, {}).expect(422);
    await cancel(admin, move.id, { reason: '   ' }).expect(422);
    await cancel(clerk1, move.id, { reason: 'буруу' }).expect(403);
    const seen = (await http().get(`/api/v1/location-moves/${move.id}`).set(bearer(clerk1)))
      .body as MoveJson;
    expect(seen.canCancel).toBe(false);
    expect(move.canCancel).toBe(true);

    // Two presses at once send the goods back one time.
    const answers = await Promise.all([
      cancel(admin, move.id, { reason: 'Буруу бараа бичсэн' }),
      cancel(admin, move.id, { reason: 'Буруу бараа бичсэн' }),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    const cancelled = answers[0].body as MoveJson;
    expect(cancelled).toMatchObject({
      status: 'CANCELLED',
      stage: 'CANCELLED',
      postedAt: null,
      cancelReason: 'Буруу бараа бичсэн',
      canCancel: false,
    });
    expect(cancelled.cancelledByName).not.toBeNull();
    expect(cancelled.signoffs.every((row) => row.confirmedAt !== null)).toBe(true);
    expect([await stockOf(wh1.id, cola.id), await stockOf(store1.id, cola.id)]).toEqual(before);
    expect(await binQty(colaBin, cola.id)).toBe(shelf);

    const { rows } = await sql.query<{ source: string; dest: string; note: string }>(
      `SELECT source_warehouse_id::text AS source, dest_warehouse_id::text AS dest, note
         FROM transfers WHERE note LIKE $1 ORDER BY id`,
      [`${cancelled.number}%`],
    );
    expect(rows).toEqual([
      { source: String(wh1.id), dest: String(store1.id), note: cancelled.number },
      {
        source: String(store1.id),
        dest: String(wh1.id),
        note: `${cancelled.number} · Буруу бараа бичсэн`,
      },
    ]);
    await confirm(clerk1, cancelled, store1.id, 'DEST', (line) => line.qty).expect(409);
    await http().post(`/api/v1/location-moves/${move.id}/reopen`).set(bearer(admin)).expect(409);
  });

  it('takes goods back into a warehouse that is not their home, and below zero', async () => {
    // Water lives in WH1; WH2 sends some it never had to the hall, which sells it on.
    const move = await posted({
      productId: water.id,
      sourceWarehouseId: wh2.id,
      destWarehouseId: store2.id,
      qty: '7',
    });
    expect(await stockOf(wh2.id, water.id)).toBe('-7.000');
    await posted({
      productId: water.id,
      sourceWarehouseId: store2.id,
      destWarehouseId: store1.id,
      qty: '3',
    });
    await cancel(admin, move.id, { reason: 'Хөдөлгөөн болоогүй' }).expect(200);
    expect(await stockOf(wh2.id, water.id)).toBe('0.000');
    expect(await stockOf(store2.id, water.id)).toBe('-3.000');
  });

  it('keeps the home rule, one line per route and the draft to edit', async () => {
    const draft = (
      await http()
        .post('/api/v1/location-moves')
        .set(bearer(admin))
        .set(idempotency())
        .send({})
        .expect(201)
    ).body as MoveJson;
    // Cola lives in WH1: another wholesale warehouse never receives it.
    const refused = await http()
      .post(`/api/v1/location-moves/${draft.id}/lines`)
      .set(bearer(admin))
      .send({ productId: cola.id, sourceWarehouseId: wh1.id, destWarehouseId: wh2.id, qty: '1' })
      .expect(409);
    expect((refused.body as { code: string }).code).toBe('PRODUCT_NOT_IN_WAREHOUSE');
    const line = {
      productId: cola.id,
      sourceWarehouseId: store1.id,
      destWarehouseId: wh1.id,
      qty: '2',
    };
    await http()
      .post(`/api/v1/location-moves/${draft.id}/lines`)
      .set(bearer(admin))
      .send(line)
      .expect(200);
    const duplicate = await http()
      .post(`/api/v1/location-moves/${draft.id}/lines`)
      .set(bearer(admin))
      .send(line)
      .expect(409);
    expect((duplicate.body as { code: string }).code).toBe('DUPLICATE_VALUE');

    const sent = (
      await http().post(`/api/v1/location-moves/${draft.id}/send`).set(bearer(admin)).expect(200)
    ).body as MoveJson;
    await confirm(clerk1, sent, store1.id, 'SOURCE', () => '2').expect(200);
    // Taken back to the draft: every confirmation is cleared.
    const reopened = (
      await http().post(`/api/v1/location-moves/${draft.id}/reopen`).set(bearer(admin)).expect(200)
    ).body as MoveJson;
    expect(reopened.status).toBe('DRAFT');
    expect(reopened.signoffs).toHaveLength(0);
    expect(reopened.lines[0]?.sentQty).toBeNull();
    const cancelled = (
      await http()
        .post(`/api/v1/location-moves/${draft.id}/cancel`)
        .set(bearer(admin))
        .send({ reason: 'алдаа' })
        .expect(200)
    ).body as MoveJson;
    expect(cancelled.status).toBe('CANCELLED');
    // Sending an empty move is refused.
    const empty = (
      await http()
        .post('/api/v1/location-moves')
        .set(bearer(admin))
        .set(idempotency())
        .send({})
        .expect(201)
    ).body as MoveJson;
    const none = await http()
      .post(`/api/v1/location-moves/${empty.id}/send`)
      .set(bearer(admin))
      .expect(409);
    expect((none.body as { code: string }).code).toBe('LOCATION_MOVE_EMPTY');
  });
});
