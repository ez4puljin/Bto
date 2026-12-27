import type { INestApplicationContext } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp, createWorker, waitFor } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi, type WarehouseJson } from '../harness/inventory';
import { type CustomerJson, partnersApi } from '../harness/partners';
import { pricingApi } from '../harness/pricing';
import type { OrderJson } from '../harness/sales';
import { repApi, repOrderBody } from '../harness/sales-rep';

interface PaperJson {
  id: number;
  kind: 'PICK_LIST' | 'MOVEMENT';
  orderId: number;
  orderNumber: string | null;
  urgent: boolean;
  warehouseId: number;
  hallName: string | null;
  state: string;
  printedAt: string | null;
}
type DetailJson = OrderJson & { stageId: number };

/**
 * A hall movement sent from the staff app (ADR-0411): the main load waits on its stage; an urgent one
 * is confirmed at once and its pick lists print on the warehouses' printers, then each warehouse's
 * movement document when its part is prepared. What no printer took, and the main load's documents,
 * wait for the warehouse lead's PC, which takes each once. Synthetic data.
 */
describe('hall movements’ papers printing by themselves', () => {
  let app: NestExpressApplication;
  let worker: INestApplicationContext;
  let sql: Client;
  let admin: string;
  let rep: string;
  let lead: string;
  let keeperA: string;
  let whA: WarehouseJson;
  let whB: WarehouseJson;
  let hall: WarehouseJson;
  let bins: Map<number, number>;
  let cola: ProductJson;
  let beer: ProductJson;
  let shop: CustomerJson;
  let stages: { id: number; name: string }[];
  let station: { id: number; key: string };
  const http = () => request(app.getHttpServer());
  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;
  const stageId = (name: string) => stages.find((stage) => stage.name === name)?.id ?? 0;
  const detail = async (id: number) =>
    (await http().get(`/api/v1/sales-orders/${id}`).set(bearer(admin)).expect(200))
      .body as DetailJson;
  const papers = async (query = '') =>
    (await http().get(`/api/v1/printing/transfer-papers${query}`).set(bearer(lead)).expect(200))
      .body as PaperJson[];
  const ofOrder = async (id: number, query = '') =>
    (await papers(query))
      .filter((paper) => paper.orderId === id)
      .sort((a, b) => a.warehouseId - b.warehouseId);
  const take = async (ids: number[]) =>
    (
      (
        await http()
          .post('/api/v1/printing/transfer-papers/take')
          .set(bearer(lead))
          .send({ ids })
          .expect(200)
      ).body as PaperJson[]
    ).map((paper) => paper.id);
  /** The printer's PC called a moment ago. */
  const printerReady = () =>
    sql.query(
      `UPDATE print_stations SET last_seen_at = now(), printer_state = 'OK' WHERE id = $1`,
      [station.id],
    );
  const send = async (urgent: boolean, products: ProductJson[] = [cola, beer]) =>
    (
      await repApi(app, rep).order(
        repOrderBody(
          stageId('Худалдагч захиалга'),
          shop.id,
          products.map((product) => ({ productUnitId: pcs(product), qty: '3' })),
          { urgent },
        ),
      )
    ).id;
  const pick = async (orderId: number, warehouse: WarehouseJson, qty: string) => {
    const lines = (await detail(orderId)).lines.filter((line) => line.warehouseId === warehouse.id);
    await http()
      .post(`/api/v1/sales-orders/${orderId}/picks/${warehouse.id}/pick`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ lines: lines.map(({ id }) => ({ lineId: id, qty, binId: bins.get(warehouse.id) })) })
      .expect(200);
  };
  /** The next slip at A's printer, taken and reported printed as its bridge does. */
  const slip = async () => {
    const job = (
      (
        await http()
          .get('/api/v1/print-bridge/next')
          .set('Authorization', `Bearer ${station.key}`)
          .set('X-Printer-State', 'OK')
          .expect(200)
      ).body as { job: { id: number; labels: number } | null }
    ).job;
    if (!job) throw new Error('no slip came');
    await http()
      .post(`/api/v1/print-bridge/jobs/${job.id}/done`)
      .set('Authorization', `Bearer ${station.key}`)
      .send({ ok: true })
      .expect(200);
    return job;
  };
  const settled = (orderId: number, kind: string) =>
    waitFor(async () => {
      const own = (await ofOrder(orderId)).filter((paper) => paper.kind === kind);
      const { rows } = await sql.query<{ open: string }>(
        `SELECT count(*) AS open FROM transfer_papers
          WHERE order_id = $1 AND target = 'WAREHOUSE' AND job_id IS NULL AND miss IS NULL AND taken_at IS NULL`,
        [orderId],
      );
      return rows[0]?.open === '0' ? own : undefined;
    });

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    whA = await inventory.warehouse('TPA');
    whB = await inventory.warehouse('TPB');
    hall = await inventory.warehouse('TPH', 'STORE');
    bins = new Map([
      [whA.id, (await inventory.bin(whA.id, 'A-01-01')).id],
      [whB.id, (await inventory.bin(whB.id, 'B-01-01')).id],
    ]);
    rep = (await login(app, await seedUser(app, { roles: ['SALES_REP'] }))).accessToken;
    keeperA = (
      await login(app, await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [whA.id] }))
    ).accessToken;
    const role = await http()
      .post('/api/v1/roles')
      .set(bearer(admin))
      .send({
        name: 'Агуулахын ахлах TP',
        permissions: ['sales.orders.read', 'sales.boards.overview'],
      })
      .expect(201);
    const leadUser = await seedUser(app, { roles: [], warehouseIds: [whA.id, whB.id] });
    await http()
      .patch(`/api/v1/users/${leadUser.id}`)
      .set(bearer(admin))
      .send({ roleIds: [(role.body as { id: number }).id] })
      .expect(200);
    lead = (await login(app, leadUser)).accessToken;

    const catalog = catalogApi(app, admin);
    const categoryId = await catalog.category('Хөдөлгөөний бараа');
    const baseUomId = await catalog.uomId('PCS');
    cola = await catalog.product({ sku: '7961', name: 'Заалны кола', categoryId, baseUomId });
    beer = await catalog.product({ sku: '7962', name: 'Заалны пиво', categoryId, baseUomId });
    await inventory.setHome(cola.id, whA.id);
    await inventory.setHome(beer.id, whB.id);
    const pricing = pricingApi(app, admin);
    const profile = await pricing.profile('Хөдөлгөөн: Ундаа');
    await pricing.terms(cola.id, '1000', profile, null);
    await pricing.terms(beer.id, '2000', profile, null);
    await http()
      .post('/api/v1/pricing/sale-ready')
      .set(bearer(admin))
      .set(idempotency())
      .send({ productIds: [cola.id, beer.id] })
      .expect(200);
    for (const [product, warehouse] of [
      [cola, whA],
      [beer, whB],
    ] as const) {
      const made = await http()
        .post('/api/v1/adjustments')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          warehouseId: warehouse.id,
          reason: 'SURPLUS',
          lines: [
            {
              productUnitId: pcs(product),
              enteredQty: '50',
              binId: bins.get(warehouse.id),
              unitCost: '500',
            },
          ],
        })
        .expect(201);
      const id = (made.body as { id: number }).id;
      await http().post(`/api/v1/adjustments/${id}/submit`).set(bearer(admin)).expect(200);
      await http()
        .post(`/api/v1/adjustments/${id}/post`)
        .set(bearer(admin))
        .set(idempotency())
        .send({})
        .expect(200);
    }
    shop = await partnersApi(app, admin).customer({ name: 'Үндсэн заал TP' });
    const board = await http()
      .post('/api/v1/sales-boards')
      .set(bearer(admin))
      .send({ name: 'TP заал' })
      .expect(201);
    const pipeline = await http()
      .post('/api/v1/sales-pipelines')
      .set(bearer(admin))
      .send({
        boardId: (board.body as { id: number }).id,
        name: 'Агуулах → Заал TP',
        visibility: 'PUBLIC',
        ownOrdersOnly: false,
        kind: 'TRANSFER',
        transferWarehouseId: hall.id,
        roles: { VIEW: [], MANAGE: [], ALL_ORDERS: [] },
        stages: (
          [
            ['Худалдагч захиалга', 'NONE', false],
            ['Батлах', 'CONFIRM', false],
            ['Падаан хэвлэх', 'NONE', true],
            ['Бэлдэх', 'PICK', false],
            ['Орсон', 'TRANSFER', false],
          ] as const
        ).map(([name, action, printPickList]) => ({
          name,
          action,
          printPickList,
          printDeliveryNote: false,
          roles: { VIEW: [], EDIT: [], MOVE: [] },
        })),
      })
      .expect(201);
    stages = (pipeline.body as { stages: { id: number; name: string }[] }).stages;
    const made = (
      await http()
        .post('/api/v1/printing/stations')
        .set(bearer(admin))
        .set(idempotency())
        .send({ name: 'TP А 80', kind: 'bridge', warehouseIds: [whA.id] })
        .expect(201)
    ).body as { station: { id: number }; key: string };
    station = { id: made.station.id, key: made.key };
    worker = await createWorker();
  }, 120_000);

  afterAll(async () => {
    if (app) await expectReconciled(app);
    await worker?.close();
    await sql?.end();
    await app?.close();
  });

  it('tells the app which pipelines move goods to a hall', async () => {
    const context = await http().get('/api/v1/sales-rep/context').set(bearer(rep)).expect(200);
    expect(JSON.stringify(context.body)).toContain('"kind":"TRANSFER"');
  });

  it('leaves the main load waiting on its stage, with nothing printed', async () => {
    const id = await send(false);
    expect(await detail(id)).toMatchObject({
      status: 'DRAFT',
      stageId: stageId('Худалдагч захиалга'),
    });
    expect(await ofOrder(id)).toEqual([]);
  });

  it('confirms an urgent one at once and prints each warehouse’s pick list on its printer', async () => {
    await printerReady();
    const id = await send(true);
    // Where printed orders stand, reserved, never past the picking.
    expect(await detail(id)).toMatchObject({
      status: 'CONFIRMED',
      stageId: stageId('Падаан хэвлэх'),
      number: expect.any(String),
    });
    const lists = await settled(id, 'PICK_LIST');
    expect(lists).toMatchObject([
      { warehouseId: whA.id, urgent: true, hallName: hall.name, state: 'printing' },
      // B has no printer: the lead's PC prints it.
      { warehouseId: whB.id, state: 'no_printer', printedAt: null },
    ]);
    expect((await slip()).labels).toBe(1);
    expect(await ofOrder(id)).toMatchObject([
      { state: 'printed', printedAt: expect.any(String) },
      { state: 'no_printer' },
    ]);
    const waiting = await ofOrder(id, '?waiting=true');
    expect(waiting.map((paper) => paper.warehouseId)).toEqual([whB.id]);

    // A prepares its part: its movement document comes out there; the pick list is of no use now.
    await printerReady();
    await pick(id, whA, '2');
    const movements = await settled(id, 'MOVEMENT');
    expect(movements).toMatchObject([{ warehouseId: whA.id, state: 'printing' }]);
    await slip();
    expect(
      (await ofOrder(id)).map((paper) => [paper.warehouseId, paper.kind, paper.state]),
    ).toEqual([
      [whA.id, 'MOVEMENT', 'printed'],
      [whB.id, 'PICK_LIST', 'no_printer'],
    ]);
  });

  it('gives a paper to one PC only', async () => {
    const id = await send(true, [beer]);
    const [paper] = await settled(id, 'PICK_LIST');
    const [first, second] = await Promise.all([take([paper?.id ?? 0]), take([paper?.id ?? 0])]);
    expect([...first, ...second]).toEqual([paper?.id]);
    expect(await ofOrder(id, '?waiting=true')).toEqual([]);
    expect(await ofOrder(id)).toMatchObject([{ state: 'taken', printedAt: expect.any(String) }]);
  });

  it('keeps the main load’s movement documents for the lead’s PC', async () => {
    const id = await send(false);
    await http()
      .post(`/api/v1/sales-orders/${id}/move`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ stageId: stageId('Батлах') })
      .expect(200);
    expect(await ofOrder(id)).toEqual([]);
    await pick(id, whA, '3');
    expect(await ofOrder(id, '?waiting=true')).toMatchObject([
      { kind: 'MOVEMENT', warehouseId: whA.id, urgent: false, state: 'lead' },
    ]);
    // Nothing was prepared at B: no goods, no paper.
    await pick(id, whB, '0');
    expect(await ofOrder(id, '?waiting=true')).toHaveLength(1);
  });

  it('is for those who oversee the boards', async () => {
    await http().get('/api/v1/printing/transfer-papers').set(bearer(keeperA)).expect(403);
    await http()
      .post('/api/v1/printing/transfer-papers/take')
      .set(bearer(rep))
      .send({ ids: [1] })
      .expect(403);
    await http()
      .post('/api/v1/printing/transfer-papers/take')
      .set(bearer(lead))
      .send({ ids: [] })
      .expect(422);
  });
});
