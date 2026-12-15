import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer } from '../harness/identity';
import { expectReconciled, inventoryApi, type WarehouseJson } from '../harness/inventory';
import { partnersApi } from '../harness/partners';
import { posActors, posStore, saleDoc, saleEvent } from '../harness/pos';
import { salesApi } from '../harness/sales';

interface StageJson {
  id: number;
  name: string;
  archivedAt: string | null;
}
interface PipelineJson {
  id: number;
  stages: StageJson[];
}
interface HallResultJson {
  warehouseId: number;
  low: number;
  soldOut: number;
  soldOutAlreadyOrdered: number;
  soldOutNothingFree: number;
  soldOutNotSellable: number;
  orders: { id: number; lines: number; reason: string }[];
  error: string | null;
}

const ROLES = { VIEW: [], EDIT: [], MOVE: [] };
const NO_ROLES = { VIEW: [], MANAGE: [], ALL_ORDERS: [] };
const stageBody = (name: string, action: string) => ({
  name,
  action,
  printPickList: false,
  printDeliveryNote: false,
  roles: ROLES,
});

/**
 * A hall's automatic order of what ran out (ADR-0361): the products without a minimum in the hall
 * that its tills sold within the window and that have nothing left there go on one HALL_STOCK_OUT
 * order, each at the hall's maximum, else what the hall last received, never more than the home
 * has free and never twice; a product with a minimum stays the minimums' own. Synthetic data only.
 */
describe('pos hall stock-out orders', () => {
  let app: NestExpressApplication;
  let migrator: Client;
  let admin: string;
  let wh: WarehouseJson;
  let shelf: number;
  let store: Awaited<ReturnType<typeof posStore>>;
  let pipeline: PipelineJson;
  const http = () => request(app.getHttpServer());

  /** Puts `qty` pieces into the wholesale warehouse, the products' home. */
  const homeStock = async (product: ProductJson, qty: string) => {
    const created = await http()
      .post('/api/v1/adjustments')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        warehouseId: wh.id,
        reason: 'SURPLUS',
        lines: [
          {
            productUnitId: unitOf(product, 'PCS').id,
            enteredQty: qty,
            binId: shelf,
            unitCost: '700',
          },
        ],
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

  beforeAll(async () => {
    app = await createHttpApp();
    migrator = await connectAs('admin');
    admin = (await posActors(app)).admin;
    store = await posStore(app, admin, 'HSO');
    const inventory = inventoryApi(app, admin);
    wh = await inventory.warehouse('HSOW');
    shelf = (await inventory.bin(wh.id, 'A-01-01')).id;
    const boardId = (
      (
        await http()
          .post('/api/v1/sales-boards')
          .set(bearer(admin))
          .send({ name: 'Заал HSO' })
          .expect(201)
      ).body as { id: number }
    ).id;
    pipeline = (
      await http()
        .post('/api/v1/sales-pipelines')
        .set(bearer(admin))
        .send({
          boardId,
          name: 'Агуулах ---> Заал HSO',
          visibility: 'PUBLIC',
          ownOrdersOnly: false,
          kind: 'TRANSFER',
          transferWarehouseId: store.store.id,
          roles: NO_ROLES,
          stages: [
            stageBody('Худалдагчийн Захиалга', 'CONFIRM'),
            stageBody('Бэлдэх', 'PICK'),
            stageBody('Зааланд орсон', 'TRANSFER'),
          ],
        })
        .expect(201)
    ).body as PipelineJson;
  });
  afterAll(async () => {
    await expectReconciled(app);
    await migrator.end();
    await app.close();
  });

  const landing = () => {
    const found = pipeline.stages.find((entry) => entry.name === 'Худалдагчийн Захиалга');
    if (!found) throw new Error('no landing stage');
    return found;
  };
  const settings = (body: Record<string, unknown>) =>
    http().put(`/api/v1/pos/conversions/settings/${store.store.id}`).set(bearer(admin)).send(body);
  const run = async (): Promise<HallResultJson | undefined> =>
    (
      (
        await http()
          .post('/api/v1/pos/conversions/settings/hall-min/run')
          .set(bearer(admin))
          .set(idempotency())
          .expect(200)
      ).body as HallResultJson[]
    ).find((result) => result.warehouseId === store.store.id);
  const linesOf = async (orderId: number) =>
    (await salesApi(app, admin).get(orderId)).lines
      .map((line) => ({ productId: line.productId, qty: line.qty }))
      .sort((a, b) => a.productId - b.productId);
  const reasonOf = async (orderId: number) =>
    (
      await migrator.query<{ auto_reason: string | null }>(
        'SELECT auto_reason FROM sales_orders WHERE id = $1',
        [orderId],
      )
    ).rows[0]?.auto_reason;

  it('orders what sold and ran out, once, and leaves the minimums their own', async () => {
    // What the hall received (SALESFLOOR) is what it last got of each product.
    const outA = await store.product('9101', 'Талх', '1000', '5');
    const partB = await store.product('9102', 'Сүү', '1000', '5');
    const neverC = await store.product('9103', 'Давс', '1000', '0');
    const minD = await store.product('9104', 'Тос', '1000', '4');
    const maxE = await store.product('9105', 'Гурил', '1000', '3');
    const emptyF = await store.product('9106', 'Будаа', '1000', '2');
    const oldG = await store.product('9107', 'Чихэр', '1000', '2');
    const capH = await store.product('9108', 'Ус', '1000', '6');
    const all = [outA, partB, neverC, minD, maxE, emptyF, oldG, capH];
    for (const product of all) await inventoryApi(app, admin).setHome(product.id, wh.id);
    for (const product of [outA, partB, neverC, minD, maxE, oldG]) await homeStock(product, '20');
    await homeStock(capH, '3');
    // D keeps a minimum in the hall; E only a maximum.
    for (const [product, levels] of [
      [minD, { minQty: '2' }],
      [maxE, { maxQty: '8' }],
    ] as const) {
      await http()
        .put('/api/v1/product-locations')
        .set(bearer(admin))
        .send({ warehouseId: store.store.id, productId: product.id, ...levels })
        .expect(200);
    }

    const shift = await store.openShift();
    const outcomes = await store.replay([
      saleEvent(
        saleDoc(
          [
            { product: outA, qty: '5' },
            { product: partB, qty: '2' },
            { product: minD, qty: '4' },
            { product: maxE, qty: '3' },
            { product: emptyF, qty: '2' },
            { product: oldG, qty: '2' },
            { product: capH, qty: '6' },
          ],
          {
            tillCode: store.till.code,
            shiftClientId: shift.clientId,
            cashierUserId: store.cashierId,
            number: store.nextNumber(),
          },
          (product) => store.retailPrice(product),
        ),
      ),
    ]);
    expect(outcomes[0]?.status).toBe('APPLIED');
    // G's sale is forty days old: outside the window (the append-only ledger's guard set aside
    // for this one test row).
    await migrator.query('BEGIN');
    try {
      await migrator.query('SET LOCAL session_replication_role = replica');
      await migrator.query(
        `UPDATE stock_ledger SET posted_at = now() - interval '40 days'
          WHERE doc_type = 'POS' AND product_id = $1`,
        [oldG.id],
      );
      await migrator.query('COMMIT');
    } catch (error) {
      await migrator.query('ROLLBACK');
      throw error;
    }

    const hall = await partnersApi(app, admin).customer({ name: 'Заал HSO' });
    // Switched off (the default for the stock-outs, and the minimums switched off here too): the
    // hall is not checked at all.
    await settings({
      pipelineId: pipeline.id,
      stageId: landing().id,
      customerId: hall.id,
      autoMin: false,
    }).expect(200);
    expect(await run()).toBeUndefined();
    // The window is 1–365 days.
    await settings({
      pipelineId: pipeline.id,
      stageId: landing().id,
      customerId: hall.id,
      autoStockOut: true,
      stockOutDays: 0,
    }).expect(422);
    const saved = (
      await settings({
        pipelineId: pipeline.id,
        stageId: landing().id,
        customerId: hall.id,
        autoStockOut: true,
      }).expect(200)
    ).body as {
      locations: {
        warehouseId: number;
        autoMin: boolean;
        autoStockOut: boolean;
        stockOutDays: number;
      }[];
    };
    expect(saved.locations.find((entry) => entry.warehouseId === store.store.id)).toMatchObject({
      autoMin: false,
      autoStockOut: true,
      stockOutDays: 30,
    });

    // A, E, F and H sold and ran out (B has some left, C never sold, D has a minimum, G sold too
    // long ago); F's home has nothing free. A as last received (5), E up to its maximum (8), H at
    // what its home has free (3 of 6).
    const first = await run();
    expect(first).toMatchObject({
      low: 0,
      soldOut: 4,
      soldOutAlreadyOrdered: 0,
      soldOutNothingFree: 1,
      soldOutNotSellable: 0,
      error: null,
    });
    expect(first?.orders).toHaveLength(1);
    const autoId = first?.orders[0]?.id ?? 0;
    expect(first?.orders[0]?.reason).toBe('HALL_STOCK_OUT');
    expect(await reasonOf(autoId)).toBe('HALL_STOCK_OUT');
    expect(await salesApi(app, admin).get(autoId)).toMatchObject({
      status: 'CONFIRMED',
      customerId: hall.id,
    });
    expect(await linesOf(autoId)).toEqual(
      [
        { productId: outA.id, qty: '5' },
        { productId: maxE.id, qty: '8' },
        { productId: capH.id, qty: '3' },
      ].sort((a, b) => a.productId - b.productId),
    );

    // Never twice.
    expect(await run()).toMatchObject({
      soldOut: 4,
      soldOutAlreadyOrdered: 3,
      soldOutNothingFree: 1,
      orders: [],
    });

    // The minimums switched on: D goes on its own HALL_MIN order; the stock-outs ask nothing new.
    await settings({
      pipelineId: pipeline.id,
      stageId: landing().id,
      customerId: hall.id,
      autoMin: true,
    }).expect(200);
    const both = await run();
    expect(both).toMatchObject({ low: 1, soldOut: 4, soldOutAlreadyOrdered: 3 });
    expect(both?.orders.map((order) => order.reason)).toEqual(['HALL_MIN']);
    const minId = both?.orders[0]?.id ?? 0;
    expect(await reasonOf(minId)).toBe('HALL_MIN');
    expect(await linesOf(minId)).toEqual([{ productId: minD.id, qty: '4' }]);
    expect(neverC.id).toBeGreaterThan(0);
  });
});
