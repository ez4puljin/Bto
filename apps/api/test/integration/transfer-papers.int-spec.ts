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
  batchId: number | null;
  orders: number;
  target: 'WAREHOUSE' | 'LEAD';
  closed: boolean;
  urgent: boolean;
  warehouseId: number;
  hallName: string | null;
  state: string;
  printedAt: string | null;
}
type DetailJson = OrderJson & { stageId: number };
interface RowJson {
  batchId: number | null;
  urgent: boolean;
  closedAt: string | null;
  orders: { id: number; status: string; createdByName: string | null }[];
  cells: { warehouseId: number; status: string; products: number; short: number; sent: boolean }[];
  finishStageId: number | null;
}
interface BoardJson {
  halls: { pipelineId: number; canSend: boolean }[];
  warehouses: { id: number; name: string }[];
  waiting: {
    orderId: number;
    urgent: boolean;
    unchosen: boolean;
    products: number;
    warehouseIds: number[];
  }[];
  open: RowJson[];
  doneToday: RowJson[];
}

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
  const board = async (token = admin) =>
    (await http().get('/api/v1/sales-boards/transfers').set(bearer(token)).expect(200))
      .body as BoardJson;
  const dispatch = (orderIds: number[], target: 'WAREHOUSE' | 'LEAD', token = admin) =>
    http()
      .post('/api/v1/sales-boards/transfers/dispatch')
      .set(bearer(token))
      .set(idempotency())
      .send({ orderIds, target });
  const send2 = async () => [await send(false), await send(false)];
  /** A batch sent to the warehouses. */
  const batchOf = async (ids: number[], target: 'WAREHOUSE' | 'LEAD') => {
    const sent = (await dispatch(ids, target).expect(200)).body as {
      batchIds: number[];
      orderIds: number[];
    };
    expect(sent).toEqual({ batchIds: [expect.any(Number)], orderIds: [] });
    return sent.batchIds[0] ?? 0;
  };
  const pickBatch = async (batchId: number, warehouse: WarehouseJson, qty: string) => {
    const batch = (
      await http().get(`/api/v1/sales-batches/${batchId}`).set(bearer(admin)).expect(200)
    ).body as {
      warehouses: { warehouseId: number; products: { shares: { lineId: number }[] }[] }[];
    };
    const part = batch.warehouses.find((entry) => entry.warehouseId === warehouse.id);
    const lines = (part?.products ?? []).flatMap((product) => product.shares);
    await http()
      .post(`/api/v1/sales-batches/${batchId}/picks/${warehouse.id}/pick`)
      .set(bearer(admin))
      .set(idempotency())
      .send({
        lines: lines.map(({ lineId }) => ({ lineId, qty, binId: bins.get(warehouse.id) })),
      })
      .expect(200);
  };
  const ofBatch = async (batchId: number, query = '') =>
    (await papers(query))
      .filter((paper) => paper.batchId === batchId)
      .sort((a, b) => a.warehouseId - b.warehouseId);
  const cells = (row: RowJson | undefined) =>
    row?.cells.map((cell) => [cell.warehouseId, cell.status, cell.short, cell.sent]);
  const settled = (orderId: number, kind: string) =>
    waitFor(async () => {
      const { rows } = await sql.query<{ open: string }>(
        `SELECT count(*) AS open FROM transfer_papers
          WHERE order_id = $1 AND target = 'WAREHOUSE' AND job_id IS NULL AND miss IS NULL AND taken_at IS NULL`,
        [orderId],
      );
      if (rows[0]?.open !== '0') return undefined;
      return (await ofOrder(orderId)).filter((paper) => paper.kind === kind);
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
    expect(await ofOrder(id, '?waiting=true')).toMatchObject([{ kind: 'MOVEMENT', closed: true }]);
  });

  describe('the table of the hall movements (ADR-0413)', () => {
    it('ends a movement by itself when its last warehouse is done', async () => {
      const id = await send(true);
      await pick(id, whB, '3');
      expect(await detail(id)).toMatchObject({ status: 'PICKING' });
      const open = (await board()).open.find((row) => row.orders[0]?.id === id);
      expect(open).toMatchObject({ batchId: null, urgent: true, closedAt: null });
      expect(cells(open)).toEqual([
        [whA.id, 'OPEN', 0, false],
        [whB.id, 'DONE', 0, true],
      ]);
      await pick(id, whA, '2');
      expect(await detail(id)).toMatchObject({ status: 'DELIVERED', stageId: stageId('Орсон') });
      const after = await board();
      expect(after.open.some((row) => row.orders[0]?.id === id)).toBe(false);
      const done = after.doneToday.find((row) => row.orders[0]?.id === id);
      expect(done).toMatchObject({ urgent: true, closedAt: expect.any(String) });
      expect(cells(done)).toEqual([
        [whA.id, 'DONE', 1, true],
        [whB.id, 'DONE', 0, true],
      ]);
      // Exactly one push a warehouse, whoever ended it.
      const { rows } = await sql.query<{ pushes: string }>(
        `SELECT count(*) AS pushes FROM transfers t JOIN sales_orders o ON o.number = t.note WHERE o.id = $1`,
        [id],
      );
      expect(rows[0]?.pushes).toBe('2');
    });

    it('sends the waiting main load as one batch, the pick lists on the warehouses’ printers', async () => {
      const ids = await send2();
      const waiting = (await board()).waiting.filter((order) => ids.includes(order.orderId));
      expect(waiting).toMatchObject([
        { products: 2, warehouseIds: [whA.id, whB.id] },
        { products: 2, warehouseIds: [whA.id, whB.id] },
      ]);
      await printerReady();
      const batchId = await batchOf(ids, 'WAREHOUSE');
      for (const id of ids) {
        expect(await detail(id)).toMatchObject({
          status: 'CONFIRMED',
          stageId: stageId('Падаан хэвлэх'),
        });
      }
      const sent = await board();
      expect(sent.waiting.some((order) => ids.includes(order.orderId))).toBe(false);
      expect(sent.open.find((row) => row.batchId === batchId)?.orders).toHaveLength(2);
      const lists = await waitFor(async () => {
        const found = await ofBatch(batchId);
        return found.every((paper) => paper.state !== 'late') &&
          found.some((paper) => paper.state === 'no_printer')
          ? found
          : undefined;
      });
      expect(lists).toMatchObject([
        { kind: 'PICK_LIST', warehouseId: whA.id, orders: 2, target: 'WAREHOUSE' },
        { kind: 'PICK_LIST', warehouseId: whB.id, orders: 2, state: 'no_printer' },
      ]);
      await slip();

      // A is done first: its goods go, on one document at its own printer; B is not waited for.
      await printerReady();
      await pickBatch(batchId, whA, '2');
      // The slips of the tests before may stand in front of it.
      const document = async () => (await ofBatch(batchId))[0];
      while ((await document())?.state === 'printing') await slip();
      const { rows } = await sql.query<{ kind: string; papers: string }>(
        `SELECT kind, count(*) AS papers FROM transfer_papers
          WHERE batch_id = $1 AND warehouse_id = $2 GROUP BY kind ORDER BY kind`,
        [batchId, whA.id],
      );
      expect(rows).toEqual([
        { kind: 'MOVEMENT', papers: '1' },
        { kind: 'PICK_LIST', papers: '1' },
      ]);
      expect(await document()).toMatchObject({
        kind: 'MOVEMENT',
        warehouseId: whA.id,
        target: 'WAREHOUSE',
        state: 'printed',
        closed: false,
      });
      expect((await ofOrder(ids[0] ?? 0)).filter((paper) => paper.batchId === null)).toEqual([]);
      const row = (await board()).open.find((entry) => entry.batchId === batchId);
      expect(cells(row)).toEqual([
        [whA.id, 'DONE', 1, true],
        [whB.id, 'OPEN', 0, false],
      ]);

      await pickBatch(batchId, whB, '3');
      for (const id of ids) expect(await detail(id)).toMatchObject({ status: 'DELIVERED' });
      expect((await board()).doneToday.some((entry) => entry.batchId === batchId)).toBe(true);
    });

    it('prints a batch the lead took on A4 on the lead’s PC, its documents too', async () => {
      const ids = await send2();
      const batchId = await batchOf(ids, 'LEAD');
      const lists = await ofBatch(batchId, '?waiting=true');
      expect(lists).toMatchObject([
        { kind: 'PICK_LIST', warehouseId: whA.id, target: 'LEAD', state: 'lead' },
        { kind: 'PICK_LIST', warehouseId: whB.id, target: 'LEAD', state: 'lead' },
      ]);
      await take(lists.map((paper) => paper.id));
      await pickBatch(batchId, whA, '3');
      await pickBatch(batchId, whB, '0');
      // B sent nothing: no document. The movement ended, A's document still waits for the lead.
      expect(await ofBatch(batchId, '?waiting=true')).toMatchObject([
        { kind: 'MOVEMENT', warehouseId: whA.id, target: 'LEAD', state: 'lead', closed: true },
      ]);
    });

    it('sends an only order alone, and an urgent one always to the warehouses', async () => {
      const id = await send(false);
      const late = await send(false);
      await sql.query('UPDATE sales_orders SET urgent = true WHERE id = $1', [late]);
      const sent = await dispatch([id, late], 'LEAD').expect(200);
      expect(sent.body).toEqual({ batchIds: [], orderIds: [id, late] });
      const { rows } = await sql.query<{ order_id: string; target: string }>(
        `SELECT DISTINCT order_id, target FROM transfer_papers WHERE order_id = ANY($1) ORDER BY order_id`,
        [[id, late]],
      );
      expect(rows.map((row) => row.target)).toEqual(['LEAD', 'WAREHOUSE']);
      // Sent already: neither goes twice.
      const again = await dispatch([id], 'LEAD').expect(409);
      expect(again.body).toMatchObject({ code: 'TRANSFER_SENT_ALREADY' });
    });

    it('makes several batches of a load over the limit of one', async () => {
      const ids: number[] = [];
      for (let index = 0; index < 52; index += 1) ids.push(await send(false, [beer]));
      const sent = (await dispatch(ids, 'LEAD').expect(200)).body as { batchIds: number[] };
      expect(sent).toEqual({ batchIds: [expect.any(Number), expect.any(Number)], orderIds: [] });
      const { rows } = await sql.query<{ orders: string }>(
        `SELECT count(*) AS orders FROM sales_orders WHERE batch_id = ANY($1)
          GROUP BY batch_id ORDER BY batch_id`,
        [sent.batchIds],
      );
      expect(rows.map((row) => row.orders)).toEqual(['50', '2']);
    });

    it('sends all or none, and only for who may move the cards', async () => {
      const id = await send(false);
      await dispatch([id, 999_999_999], 'LEAD').expect(404);
      expect(await detail(id)).toMatchObject({ status: 'DRAFT' });
      expect((await board(lead)).halls).toMatchObject([{ canSend: false }]);
      await dispatch([id], 'LEAD', lead).expect(403);
      await dispatch([], 'LEAD').expect(422);
      expect(await ofOrder(id)).toEqual([]);
    });
  });

  describe('an order made urgent by hand (ADR-0418)', () => {
    const urgent = (id: number, on: boolean, token = admin) =>
      http()
        .patch(`/api/v1/sales-orders/${id}/priority`)
        .set(bearer(token))
        .send({ urgent: on, promisedAt: null });
    const asked = async (id: number) =>
      (
        await sql.query<{ warehouse_id: string; target: string }>(
          `SELECT warehouse_id, target FROM transfer_papers
            WHERE order_id = $1 AND batch_id IS NULL AND kind = 'PICK_LIST' ORDER BY id`,
          [id],
        )
      ).rows.map((row) => [Number.parseInt(row.warehouse_id, 10), row.target]);

    it('goes from the main load to the warehouses at once, each list asked once', async () => {
      const id = await send(false);
      const changed = await urgent(id, true).expect(200);
      expect(changed.body).toMatchObject({
        urgent: true,
        status: 'CONFIRMED',
        stageId: stageId('Падаан хэвлэх'),
      });
      const table = await board();
      expect(table.waiting.some((order) => order.orderId === id)).toBe(false);
      expect(table.open.find((row) => row.orders[0]?.id === id)).toMatchObject({
        batchId: null,
        urgent: true,
      });
      const lists = [
        [whA.id, 'WAREHOUSE'],
        [whB.id, 'WAREHOUSE'],
      ];
      expect(await asked(id)).toEqual(lists);
      await urgent(id, false).expect(200);
      await urgent(id, true).expect(200);
      expect(await asked(id)).toEqual(lists);
    });

    it('leaves a batch’s order on the batch’s papers until it is taken out', async () => {
      const ids = await send2();
      const [id = 0] = ids;
      const batchId = await batchOf(ids, 'LEAD');
      await urgent(id, true).expect(200);
      expect(await asked(id)).toEqual([]);
      await urgent(id, false).expect(200);
      await http()
        .post(`/api/v1/sales-batches/${batchId}/remove`)
        .set(bearer(admin))
        .send({ orderId: id })
        .expect(200);
      await pick(id, whB, '3');
      await urgent(id, true).expect(200);
      // B's part is done: only A still prepares.
      expect(await asked(id)).toEqual([[whA.id, 'WAREHOUSE']]);
    });

    it('is not for one who neither orders the work nor moves the cards', async () => {
      const id = await send(false);
      await urgent(id, true, lead).expect(403);
      expect(await detail(id)).toMatchObject({ status: 'DRAFT', urgent: false });
    });

    it('marks an order whose app did not ask how it goes', async () => {
      const lines = [{ productUnitId: pcs(cola), qty: '1' }];
      const old = (
        await repApi(app, rep).order(repOrderBody(stageId('Худалдагч захиалга'), shop.id, lines))
      ).id;
      const chosen = await send(false);
      const waiting = new Map((await board()).waiting.map((row) => [row.orderId, row.unchosen]));
      expect(waiting.get(old)).toBe(true);
      expect(waiting.get(chosen)).toBe(false);
    });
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
