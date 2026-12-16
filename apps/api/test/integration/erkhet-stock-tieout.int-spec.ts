import type { INestApplicationContext } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Decimal } from '@tugeel/shared/money';
import type { Client } from 'pg';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { inTransaction } from '../../src/common/db/transaction';
import { ERKHET_FETCH, type ErkhetFetch } from '../../src/integrations/erkhet';
import { ErkhetStockFlowService } from '../../src/modules/erkhet/services/erkhet-stock-flow.service';
import { systemActor } from '../../src/modules/identity';
import { AdjustmentsService } from '../../src/modules/inventory';
import { WorkerModule } from '../../src/worker.module';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, customRoleUser, login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi } from '../harness/inventory';

/** Not a real sign-in: no test reaches Erkhet, the «Erkhet» below is scripted. */
const PASSWORD = 'test-erkhet-password-not-real';
const COMPANY = '1234567890';
/** The report form's location ids of the locations the tie-out reads (ERKHET_STOCK_LOCATIONS). */
const CODE_OF: Record<string, string> = {
  '1': '01',
  '2': '02',
  '5': '03',
  '10': '08',
  '14': '10',
  '11': '11',
  '12': '12',
  '13': '13',
};

interface Row {
  location: string;
  itemCodes: string[];
  sku: string | null;
  erkhet: string;
  bto: string;
  diff: string;
  state: string;
}

/**
 * The stock tie-out (ADR-0370): Erkhet's closing stock of the opening day per location against
 * Bto's opening stock of the location's warehouse; a correcting run posts only what differs, as
 * opening adjustments, and a repeat finds nothing.
 */
describe('Erkhet stock tie-out (integration)', () => {
  let app: NestExpressApplication;
  let worker: INestApplicationContext;
  let flow: ErkhetStockFlowService;
  let sql: Client;
  let admin: string;
  let reader: string;
  let apple: ProductJson;
  let pear: ProductJson;
  let plum: ProductJson;
  const http = () => request(app.getHttpServer());

  /** Erkhet's report per location code: [item code, name, closing count, closing amount]. */
  const erkhet: { report: Record<string, [string, string, string, string][]>; posts: number } = {
    report: {},
    posts: 0,
  };

  const reportOf = (code: string): string => {
    const empty = '<td></td>'.repeat(9);
    const items = (erkhet.report[code] ?? [])
      .map(
        ([item, name, qty, amount]) =>
          `<tr style="text-align:right; " class="" igroup="inventory_id" iid="1"><td>${item}</td><td>${name}</td>` +
          ['0.00', '0.00', '0.00', '0.00', '0.00', '0.00', qty, amount, '0.00']
            .map((cell) => `<td>${cell}</td>`)
            .join('') +
          '</tr>',
      )
      .join('');
    return (
      `<table><tr igroup="inv_location_id" iid="1"><td>${code}</td><td>Байршил</td>${empty}</tr>` +
      `<tr igroup="account_id" iid="40"><td>150101</td><td>Бараа</td>${empty}</tr>${items}</table>`
    );
  };

  const scriptedErkhet: ErkhetFetch = (url, init) => {
    const headers = init.headers as Record<string, string>;
    const { pathname } = new URL(url);
    const redirect = (location: string, cookie?: string) =>
      new Response(null, {
        status: 302,
        headers: { location, ...(cookie ? { 'set-cookie': cookie } : {}) },
      });
    if (pathname === '/login/' && init.method !== 'POST') {
      return Promise.resolve(
        new Response('<form>', { headers: { 'set-cookie': 'csrftoken=t1; Path=/' } }),
      );
    }
    if (pathname === '/login/') {
      const form = new URLSearchParams(typeof init.body === 'string' ? init.body : '');
      return Promise.resolve(
        form.get('password') === PASSWORD && form.get('login_with') === 'tester'
          ? redirect(`/${COMPANY}/`, 'sessionid=s1; Path=/')
          : new Response('<form>wrong</form>'),
      );
    }
    if (!headers.Cookie?.includes('sessionid=s1')) return Promise.resolve(redirect('/login/'));
    if (pathname === `/${COMPANY}/`) return Promise.resolve(new Response('home'));
    if (pathname === `/${COMPANY}/inventory/report/generate/` && init.method === 'POST') {
      erkhet.posts += 1;
      const form = new URLSearchParams(typeof init.body === 'string' ? init.body : '');
      const code = CODE_OF[form.get('inv_location') ?? ''];
      if (!code || form.get('begin_date') !== '2026-12-06') {
        return Promise.resolve(new Response('<html>', { status: 400 }));
      }
      return Promise.resolve(new Response(reportOf(code)));
    }
    return Promise.resolve(new Response('<html>', { status: 404 }));
  };

  const overview = async () =>
    (await http().get('/api/v1/erkhet/stock').set(bearer(admin)).expect(200)).body as {
      configured: boolean;
      openingDate: string;
      latest: { id: number; summary: { states: Record<string, number>; documents: string[] } };
      failed: { failure: string } | null;
    };
  const rows = async (query: Record<string, string> = {}) =>
    (
      (await http().get('/api/v1/erkhet/stock/rows').query(query).set(bearer(admin)).expect(200))
        .body as { data: Row[] }
    ).data;
  const runOnce = async (correct: boolean) => {
    const started = await http()
      .post('/api/v1/erkhet/stock/runs')
      .set(bearer(admin))
      .send({ correct })
      .expect(200);
    const { run } = started.body as { run: { id: number } };
    return flow.execute(run.id);
  };
  const openingOf = async (warehouseId: number, productId: number): Promise<string> => {
    const totals = await app.get(AdjustmentsService).openingTotals([warehouseId]);
    return (totals.find((row) => row.productId === productId)?.qtyBase ?? new Decimal(0)).toFixed(
      3,
    );
  };
  /** The tie-out's warehouse of a code: the one the installation has, or a new one. */
  const warehouseOf = async (code: string, kind: 'WHOLESALE' | 'STORE') => {
    const found = await sql.query<{ id: string }>('SELECT id FROM warehouses WHERE code = $1', [
      code,
    ]);
    const id = found.rows[0]?.id;
    return id === undefined
      ? (await inventoryApi(app, admin).warehouse(code, kind)).id
      : Number.parseInt(id, 10);
  };

  let wholesale: number;
  let store: number;

  beforeAll(async () => {
    app = await createHttpApp({
      override: (builder) => builder.overrideProvider(ERKHET_FETCH).useValue(scriptedErkhet),
    });
    // The worker's side without its job polling: the test runs each tie-out itself.
    worker = await Test.createTestingModule({ imports: [WorkerModule] })
      .overrideProvider(ERKHET_FETCH)
      .useValue(scriptedErkhet)
      .compile();
    flow = worker.get(ErkhetStockFlowService, { strict: false });
    sql = await connectAs('migrator');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    reader = await customRoleUser(app, admin, ['erkhet.sync.read']);

    await http()
      .patch('/api/v1/erkhet/settings')
      .set(bearer(admin))
      .send({
        baseUrl: 'https://erkhet.test',
        companyId: COMPANY,
        username: 'tester',
        password: PASSWORD,
      })
      .expect(200);

    wholesale = await warehouseOf('WH3', 'WHOLESALE');
    store = await warehouseOf('S1', 'STORE');
    const catalog = catalogApi(app, admin);
    const fruit = await catalog.category('Жимс (тулгалт)');
    const pcs = await catalog.uomId('PCS');
    const tag = `${Date.now()}`.slice(-5);
    apple = await catalog.product({
      sku: `81${tag}`,
      name: `Алим ${tag}`,
      categoryId: fruit,
      baseUomId: pcs,
    });
    pear = await catalog.product({
      sku: `82${tag}`,
      name: `Лийр ${tag}`,
      categoryId: fruit,
      baseUomId: pcs,
    });
    plum = await catalog.product({
      sku: `83${tag}`,
      name: `Чавга ${tag}`,
      categoryId: fruit,
      baseUomId: pcs,
    });

    // Bto's opening as the import made it: apple 10 and pear 5 in the wholesale, plum 3 in the hall.
    const inventory = inventoryApi(app, admin);
    const shelf = await inventory.bin(wholesale, `TO${tag}`);
    const floor = await inventory.systemBin(store, 'SALESFLOOR');
    const db = app.get<Db>(DB);
    const line = (product: ProductJson, qty: string, binId: number) => ({
      productId: product.id,
      productUnitId: unitOf(product, 'PCS').id,
      enteredQty: new Decimal(qty),
      factorSnapshot: new Decimal(1),
      binId,
      unitCost: new Decimal('100'),
    });
    await inTransaction(db, async (tx) => {
      const adjustments = app.get(AdjustmentsService);
      await adjustments.postSystemInTx(tx, systemActor('test'), {
        warehouseId: wholesale,
        reason: 'OPENING',
        lines: [line(apple, '10', shelf.id), line(pear, '5', shelf.id)],
      });
      await adjustments.postSystemInTx(tx, systemActor('test'), {
        warehouseId: store,
        reason: 'OPENING',
        lines: [line(plum, '3', floor.id)],
      });
    });

    erkhet.report = {
      '01': [
        [apple.sku, apple.name, '12.00', '1,440.00'],
        [pear.sku, pear.name, '5.00', '500.00'],
        ['999999', 'Bto-д байхгүй бараа', '4.00', '40.00'],
      ],
      // Paired by its name: Erkhet's code is not Bto's.
      '03': [['26Q0001', plum.name, '1.00', '100.00']],
      '13': [['905063', 'Эвхдэг ор', '-8.00', '0.00']],
    };
  });

  afterAll(async () => {
    await sql.end();
    await worker.close();
    await app.close();
  });

  it('looks without posting, showing both counts side by side', async () => {
    const before = erkhet.posts;
    expect(await runOnce(false)).toEqual({ status: 'DONE' });
    // Every location the tie-out reads, one report each.
    expect(erkhet.posts - before).toBe(Object.keys(CODE_OF).length);
    const mine = (await rows()).filter(
      (row) => row.sku === null || [apple.sku, pear.sku, plum.sku].includes(row.sku),
    );
    expect(mine).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sku: apple.sku,
          erkhet: '12.00',
          bto: '10.000',
          diff: '2.000',
          state: 'FOUND',
        }),
        expect.objectContaining({
          sku: plum.sku,
          itemCodes: ['26Q0001'],
          erkhet: '1.00',
          bto: '3.000',
          state: 'FOUND',
        }),
        expect.objectContaining({ itemCodes: ['999999'], state: 'NO_PRODUCT' }),
        expect.objectContaining({ itemCodes: ['905063'], location: '13', state: 'NO_WAREHOUSE' }),
      ]),
    );
    // «Зөвхөн зөрүүтэй» leaves the agreed pear out; the whole list has it.
    expect((await rows({ differs: 'true' })).some((row) => row.sku === pear.sku)).toBe(false);
    expect(await rows({ q: pear.sku })).toEqual([
      expect.objectContaining({ sku: pear.sku, state: 'AGREED' }),
    ]);
    expect(await openingOf(wholesale, apple.id)).toBe('10.000');
  });

  it('refuses a reader the run', async () => {
    await http()
      .post('/api/v1/erkhet/stock/runs')
      .set(bearer(reader))
      .send({ correct: true })
      .expect(403);
    await http().get('/api/v1/erkhet/stock').set(bearer(reader)).expect(200);
  });

  it('corrects only the differing rows, and a repeat finds nothing', async () => {
    expect(await runOnce(true)).toEqual({ status: 'DONE' });
    const latest = (await overview()).latest;
    // One adjustment up in the wholesale, one down in the hall.
    expect(latest.summary.documents).toHaveLength(2);
    expect(await openingOf(wholesale, apple.id)).toBe('12.000');
    expect(await openingOf(wholesale, pear.id)).toBe('5.000');
    expect(await openingOf(store, plum.id)).toBe('1.000');
    const corrected = (await rows({ state: 'CORRECTED' })).map((row) => row.sku);
    expect(corrected).toEqual(expect.arrayContaining([apple.sku, plum.sku]));
    expect(corrected).not.toContain(pear.sku);
    // Erkhet's cost of the added pieces: 1,440 / 12.
    const cost = await sql.query<{ unit_cost: string }>(
      `SELECT l.unit_cost::text AS unit_cost FROM adjustment_lines l
       JOIN adjustments a ON a.id = l.adjustment_id
       WHERE a.number = ANY($1) AND l.product_id = $2`,
      [latest.summary.documents, apple.id],
    );
    expect(cost.rows.map((row) => row.unit_cost)).toEqual(['120.0000']);

    expect(await runOnce(true)).toEqual({ status: 'DONE' });
    const again = (await overview()).latest;
    expect(again.summary.documents).toEqual([]);
    expect(again.summary.states.FOUND ?? 0).toBe(0);
    await expectReconciled(app);
  });
});
