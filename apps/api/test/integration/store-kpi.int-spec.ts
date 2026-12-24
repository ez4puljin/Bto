import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { SalesPlansService } from '../../src/modules/store-kpi/services/sales-plans.service';
import { connectAs, createHttpApp, sqlStateOf } from '../harness/apps';
import { idempotency } from '../harness/catalog';
import { bearer, customRoleUser, uniquePhone } from '../harness/identity';
import { posActors, posStore } from '../harness/pos';

interface PlanJson {
  from: string;
  to: string;
  amount: string;
  status: string;
  approvedByName: string | null;
  history: { amount: string; status: string; reason: string | null; byName: string | null }[];
}
interface EntryJson {
  userId: number | null;
  plan: PlanJson | null;
  from: string;
  to: string;
  actual: string;
  percent: string | null;
  suggested: string | null;
  forecast: string | null;
  daysLeft: number;
  dailyNeeded: string | null;
}
interface MonthJson {
  locked: boolean;
  places: {
    tillId: number;
    mode: string | null;
    positions: { id: number; name: string }[];
    entries: EntryJson[];
  }[];
}
interface PointJson {
  period: string;
  net: string;
  plan: string | null;
}
interface ItemJson {
  id: number;
  key: string;
  scorePercent: string | null;
  earned: string;
  basis: {
    kind: string;
    plan: { met: boolean | null; percent: string; actual: string; own: boolean } | null;
    race: { rank: number; of: number; prize: string; final: boolean } | null;
  } | null;
}
interface RunJson {
  id: number;
  status: string;
  lines: { userId: number; items: ItemJson[] }[];
}

/**
 * «Борлуулалтын төлөвлөгөө» (ADR-0386): a till's plan and each cashier's own, approved by hand and
 * measured against the tills' net sales, and what payroll makes of them. Synthetic data only.
 */
describe('store-kpi: sales plans and the KPIs they score', () => {
  let app: NestExpressApplication;
  let db: Db;
  let admin: string;
  let hall: Awaited<ReturnType<typeof posStore>>;
  let liquor: { id: number };
  let shiftId: number;
  let cashierPosition: number;
  let liquorPosition: number;
  let anu: number;
  let bat: number;
  let dorj: number;
  let planItem: string;
  let raceItem: string;
  let ownItem: string;
  // A month long over, that no other payroll suite uses.
  const MONTH = '2026-03';
  const http = () => request(app.getHttpServer());
  const plansPath = '/api/v1/store-kpi/sales-plans';

  const position = async (name: string): Promise<number> =>
    (
      (
        await http()
          .post('/api/v1/hr/positions')
          .set(bearer(admin))
          .send({ name, permissions: ['sales.orders.read'], grantsAdmin: false })
          .expect(201)
      ).body as { id: number }
    ).id;
  const staff = async (firstName: string, positionId: number): Promise<number> =>
    (
      (
        await http()
          .post('/api/v1/hr/staff')
          .set(bearer(admin))
          .set(idempotency())
          .send({
            firstName,
            lastName: 'Plan',
            phone: uniquePhone(),
            positionId,
            position: null,
            divisionId: null,
            employmentType: 'PERMANENT',
            gender: null,
            employedOn: null,
            scheduleId: null,
            password: 'Plan-2026',
          })
          .expect(201)
      ).body as { userId: number }
    ).userId;
  /** A receipt of a day long gone, put straight into the till's records. */
  const sold = async (
    till: { id: number },
    cashierUserId: number,
    day: string,
    total: string,
    refundsSaleId: number | null = null,
  ): Promise<number> => {
    const kind = refundsSaleId === null ? 'SALE' : 'RETURN';
    const result = await db.execute<{ id: number }>(
      sql`INSERT INTO pos_sales (client_id, edge_node_id, till_id, shift_id, cashier_user_id, number,
                                 kind, refunds_sale_id, sold_at, sold_day, subtotal, discount_total,
                                 total, vat_total)
          VALUES (${randomUUID()}, ${hall.node.id}, ${till.id}, ${shiftId}, ${cashierUserId},
                  ${randomUUID().slice(0, 18)}, ${kind}, ${refundsSaleId},
                  ${`${day}T21:30:00+08:00`}, ${day}, ${total}, 0, ${total}, 0)
          RETURNING id::int AS id`,
    );
    return result.rows[0]!.id;
  };

  const month = async (token = admin, value = MONTH): Promise<MonthJson> =>
    (await http().get(plansPath).query({ month: value }).set(bearer(token)).expect(200))
      .body as MonthJson;
  const placeOf = (view: MonthJson, tillId: number) => {
    const place = view.places.find((row) => row.tillId === tillId);
    if (!place) throw new Error(`no till ${tillId}`);
    return place;
  };
  const entryOf = (view: MonthJson, tillId: number, userId: number | null = null): EntryJson => {
    const entry = placeOf(view, tillId).entries.find((row) => row.userId === userId);
    if (!entry) throw new Error(`no entry of ${tillId}/${userId}`);
    return entry;
  };
  const setPlaces = (places: Record<string, unknown>[], expected = 200, token = admin) =>
    http()
      .put(`${plansPath}/places`)
      .query({ month: MONTH })
      .set(bearer(token))
      .send({ places })
      .expect(expected);
  const save = (body: Record<string, unknown>, expected = 200, token = admin) =>
    http()
      .put(plansPath)
      .set(bearer(token))
      .send({
        month: MONTH,
        tillId: hall.till.id,
        from: '2026-03-01',
        to: '2026-03-31',
        status: 'APPROVED',
        ...body,
      })
      .expect(expected);
  const series = async (query: Record<string, unknown>): Promise<PointJson[]> =>
    (
      (
        await http()
          .get(`${plansPath}/series`)
          .query({ month: MONTH, ...query })
          .set(bearer(admin))
          .expect(200)
      ).body as { points: PointJson[] }
    ).points;
  const positionItems = async (
    positionId: number,
    items: Record<string, unknown>[],
    expected = 200,
  ): Promise<{ key: string; prizes: string[] }[]> =>
    (
      (
        await http()
          .put(`/api/v1/payroll/positions/${positionId}`)
          .set(bearer(admin))
          .send({
            baseSalary: '1000',
            items: items.map((item) => ({
              amount: '1000',
              thresholdPercent: '0',
              evaluatorKind: 'AUTO',
              evaluatorUserId: null,
              frequency: 'MONTHLY',
              ...item,
            })),
          })
          .expect(expected)
      ).body as { items: { key: string; prizes: string[] }[] }
    ).items;
  const itemOf = (run: RunJson, userId: number, key: string): ItemJson => {
    const item = run.lines
      .find((line) => line.userId === userId)
      ?.items.find((entry) => entry.key === key);
    if (!item) throw new Error(`no item ${key} for ${userId}`);
    return item;
  };
  const getRun = async (id: number): Promise<RunJson> =>
    (await http().get(`/api/v1/payroll/runs/${id}`).set(bearer(admin)).expect(200)).body as RunJson;

  beforeAll(async () => {
    app = await createHttpApp();
    db = app.get<Db>(DB);
    admin = (await posActors(app)).admin;
    hall = await posStore(app, admin, 'PLH');
    liquor = (
      await hall.pos
        .createTill({
          edgeNodeId: hall.node.id,
          warehouseId: hall.store.id,
          code: 'К2',
          name: 'Архи',
          printerHost: null,
        })
        .expect(201)
    ).body as { id: number };
    shiftId = (await hall.openShift()).shift.id;
    const stamp = Date.now().toString(36);
    cashierPosition = await position(`Касс ${stamp}`);
    liquorPosition = await position(`Архины касс ${stamp}`);
    anu = await staff('Anu', cashierPosition);
    bat = await staff('Bat', cashierPosition);
    dorj = await staff('Dorj', liquorPosition);

    const first = await sold(hall.till, anu, '2026-03-02', '600000');
    await sold(hall.till, bat, '2026-03-02', '350000');
    await sold(hall.till, bat, '2026-03-31', '99999.99');
    // Bat takes back a part of what Anu sold: it comes off Anu's sales, on the day of the return.
    await sold(hall.till, bat, '2026-03-05', '50000', first);
    // The last evening of February is not March's.
    await sold(hall.till, anu, '2026-02-28', '700000');
    await sold(liquor, dorj, '2026-03-10', '200000');
    // A cashier of the hall selling at the liquor till for a day: not Dorj's plan.
    await sold(liquor, bat, '2026-03-11', '40000');
  });
  afterAll(async () => {
    await app.close();
  });

  it('keeps how each till is planned, a position at one till only', async () => {
    const outsider = await customRoleUser(app, admin, ['pos.read']);
    await http().get(plansPath).query({ month: MONTH }).set(bearer(outsider)).expect(403);
    const viewer = await customRoleUser(app, admin, ['pos.plans.view']);
    expect(placeOf(await month(viewer), hall.till.id)).toMatchObject({ mode: null, entries: [] });
    const hallId = hall.till.id;
    await setPlaces([{ tillId: hallId, mode: 'PLACE', positionIds: [] }], 403, viewer);
    await save({ amount: '1000000' }, 422);
    await setPlaces([], 422);
    await setPlaces([{ tillId: hallId, mode: 'PERSON', positionIds: [] }], 422);
    await setPlaces([{ tillId: hallId, mode: 'PLACE', positionIds: [999999999] }], 404);
    await setPlaces([{ tillId: 999999999, mode: 'PLACE', positionIds: [] }], 404);
    // The two positions the wrong way round, then put right in one save.
    await setPlaces([
      { tillId: hallId, mode: 'PLACE', positionIds: [liquorPosition] },
      { tillId: liquor.id, mode: 'PERSON', positionIds: [cashierPosition] },
    ]);
    await setPlaces([{ tillId: hallId, mode: 'PLACE', positionIds: [cashierPosition] }], 409);
    const view = (
      await setPlaces([
        { tillId: hallId, mode: 'PLACE', positionIds: [cashierPosition] },
        { tillId: liquor.id, mode: 'PERSON', positionIds: [liquorPosition] },
      ])
    ).body as MonthJson;
    expect(placeOf(view, liquor.id).entries.map((entry) => entry.userId)).toEqual([dorj]);
    expect(placeOf(view, hall.till.id).positions.map((row) => row.id)).toEqual([cashierPosition]);
  });

  it('counts net sales against the plan, a return off whoever sold', async () => {
    const view = await month();
    expect(entryOf(view, hall.till.id)).toMatchObject({
      plan: null,
      from: '2026-03-01',
      to: '2026-03-31',
      actual: '999999.99',
      percent: null,
      daysLeft: 0,
    });
    expect(entryOf(view, liquor.id, dorj).actual).toBe('200000.00');
    const days = await series({ tillId: hall.till.id, unit: 'DAY' });
    expect(days).toHaveLength(31);
    expect(days.filter((point) => point.net !== '0.00')).toEqual([
      { period: '2026-03-02', net: '950000.00', plan: null },
      { period: '2026-03-05', net: '-50000.00', plan: null },
      { period: '2026-03-31', net: '99999.99', plan: null },
    ]);
    const anusDays = await series({ tillId: hall.till.id, userId: anu, unit: 'DAY' });
    expect(anusDays.find((point) => point.period === '2026-03-05')?.net).toBe('-50000.00');
  });

  it('takes a plan typed and approved by hand, and a reason once it changes', async () => {
    const viewer = await customRoleUser(app, admin, ['pos.plans.view']);
    await save({ amount: '1000000' }, 403, viewer);
    await save({ amount: '0' }, 422);
    await save({ amount: '1000000', from: '2026-02-28' }, 422);
    await save({ amount: '1000000', to: '2026-04-01' }, 422);
    await save({ amount: '1000000', from: '2026-03-10', to: '2026-03-09' }, 422);
    await save({ amount: '1000000', userId: anu }, 422);
    await save({ amount: '1000000', tillId: liquor.id }, 422);
    await save({ amount: '1000000', tillId: liquor.id, userId: anu }, 422);

    let entry = entryOf(
      (await save({ amount: '900000', status: 'DRAFT' })).body as MonthJson,
      hall.till.id,
    );
    expect(entry.plan).toMatchObject({ status: 'DRAFT', approvedByName: null, history: [] });
    // A store's month is counted in billions.
    entry = entryOf(
      (await save({ amount: '1200000000', status: 'DRAFT' })).body as MonthJson,
      hall.till.id,
    );
    expect(entry).toMatchObject({ plan: { amount: '1200000000.00' }, percent: '0.08' });
    // A draft is changed and approved without a word.
    entry = entryOf((await save({ amount: '1000000' })).body as MonthJson, hall.till.id);
    expect(entry.plan).toMatchObject({ status: 'APPROVED', amount: '1000000.00' });
    expect(entry.plan?.approvedByName).not.toBeNull();
    // One tugrug short of it is 99.99 %, never 100.
    expect(entry).toMatchObject({ actual: '999999.99', percent: '99.99', forecast: null });
    await save({ amount: '950000' }, 422);
    await save({ amount: '950000', reason: '  ' }, 422);
    entry = entryOf(
      (await save({ amount: '950000', reason: 'Засвар хийсэн' })).body as MonthJson,
      hall.till.id,
    );
    expect(entry.plan?.history).toMatchObject([
      { amount: '900000.00', status: 'DRAFT', reason: null },
      { amount: '1200000000.00', status: 'DRAFT', reason: null },
      { amount: '1000000.00', status: 'APPROVED', reason: 'Засвар хийсэн' },
    ]);
    expect(entry.percent).toBe('105.26');
    // Saved again as it is: nothing is written.
    entry = entryOf((await save({ amount: '950000' })).body as MonthJson, hall.till.id);
    expect(entry.plan?.history).toHaveLength(3);

    await save({ amount: '200001', tillId: liquor.id, userId: dorj });
    const months = await series({ tillId: hall.till.id, unit: 'MONTH' });
    expect(months).toHaveLength(12);
    expect(months[2]).toEqual({ period: '2026-03', net: '999999.99', plan: '950000.00' });
    expect(months[1]).toEqual({ period: '2026-02', net: '700000.00', plan: null });
    const years = await series({ tillId: hall.till.id, unit: 'YEAR' });
    expect(years.at(-1)).toMatchObject({ period: '2026', plan: '950000.00' });
    const planned = await series({ tillId: liquor.id, unit: 'DAY' });
    expect(planned[0]?.plan).toBe('6451.65');
  });

  it('suggests by the past pace and looks ahead while a plan runs', async () => {
    const today = hall.today;
    const thisMonth = today.slice(0, 7);
    const before = (count: number): string => {
      const day = new Date(`${today}T00:00:00Z`);
      day.setUTCDate(day.getUTCDate() - count);
      return day.toISOString().slice(0, 10);
    };
    for (let count = 1; count <= 14; count += 1) {
      await sold(liquor, dorj, before(count), '1000000');
    }
    const body = (
      await http()
        .put(plansPath)
        .set(bearer(admin))
        .send({
          month: thisMonth,
          tillId: liquor.id,
          userId: dorj,
          from: today,
          to: today,
          amount: '2000000',
          status: 'APPROVED',
        })
        .expect(200)
    ).body as MonthJson;
    expect(entryOf(body, liquor.id, dorj)).toMatchObject({
      actual: '0.00',
      suggested: '1000000.00',
      forecast: '1000000.00',
      daysLeft: 1,
      dailyNeeded: '2000000.00',
    });
  });

  it('shows every staff member the approved plans, the tills’ sales and the best sellers', async () => {
    const path = '/api/v1/reports/sales-progress';
    const outsider = await customRoleUser(app, admin, ['pos.read']);
    const read = async (period: string, token = outsider) =>
      (await http().get(path).query({ period }).set(bearer(token)).expect(200)).body as {
        month: string;
        points: string[];
        tills: {
          tillId: number;
          net: string;
          nets: string[];
          cashiers: { userId: number; senior: boolean; net: string }[];
        }[];
        places: { tillId: number; mine: boolean; entries: Record<string, unknown>[] }[];
      };
    await http().get(path).query({ period: 'TODAY' }).expect(401);
    await http().get(path).query({ period: 'YEAR' }).set(bearer(outsider)).expect(422);

    const till = (view: Awaited<ReturnType<typeof read>>, id: number) =>
      view.tills.find((row) => row.tillId === id);
    // The suggestion's test above put a million on each of the fourteen days before today.
    const week = await read('WEEK');
    expect(week.points).toHaveLength(7);
    expect(week.points.at(-1)).toBe(hall.today);
    expect(till(week, liquor.id)).toMatchObject({ net: '6000000.00' });
    expect(till(week, liquor.id)?.nets.at(-1)).toBe('0.00');
    const place = week.places.find((row) => row.tillId === liquor.id);
    expect(place).toMatchObject({ mine: false });
    expect(place?.entries.find((row) => row.userId === dorj)).toMatchObject({
      plan: '2000000.00',
      actual: '0.00',
      percent: '0.00',
      state: 'ON_TRACK',
      expected: '0.00',
      today: '0.00',
      todayNeeded: '2000000.00',
      daysLeft: 1,
      mine: false,
    });
    // No plan of the hall is approved for this month: only what it sold is said.
    expect(week.places.find((row) => row.tillId === hall.till.id)?.entries).toMatchObject([
      { userId: null, plan: null, state: null, percent: null },
    ]);

    // Today by the hour: one product sold twice and brought back once.
    const product = await hall.product(`${Date.now()}`, 'Сүү', '9000', '20');
    const line = async (saleId: number, qty: string, total: string) =>
      db.execute(
        sql`INSERT INTO pos_sale_lines (sale_id, line_no, product_id, product_unit_id, product_sku,
              product_name, uom_name, qty, factor_snapshot, qty_base, basis, list_price, unit_price,
              discount_amount, subtotal, total, vat_type, vat_rate_pct, vat_amount)
            SELECT ${saleId}, 1, p.id, u.id, p.sku, p.name, 'ш', ${qty}, 1, ${qty}, 'RETAIL',
                   0, 0, 0, ${total}, ${total}, p.vat_type, 10, 0
            FROM products p JOIN product_units u ON u.product_id = p.id AND u.is_base
            WHERE p.id = ${product.id} AND u.superseded_at IS NULL`,
      );
    const sale = await sold(hall.till, anu, hall.today, '50000');
    await line(sale, '5', '50000');
    await line(await sold(hall.till, bat, hall.today, '10000', sale), '1', '10000');
    const now = await read('TODAY');
    expect(till(now, hall.till.id)).toMatchObject({ net: '40000.00' });
    expect(till(now, hall.till.id)?.nets[now.points.indexOf('21')]).toBe('40000.00');
    // The cashiers of a till, the most first; a senior holds the one-minute code (ADR-0294).
    await db.execute(
      sql`INSERT INTO user_extra_permissions (user_id, permission_code)
          VALUES (${bat}, 'pos.approval.codes')`,
    );
    await sold(hall.till, bat, hall.today, '60000');
    expect(till(await read('TODAY'), hall.till.id)?.cashiers).toMatchObject([
      { userId: bat, senior: true, net: '60000.00' },
      { userId: anu, senior: false, net: '40000.00' },
    ]);

    const products = (
      await http()
        .get(`${path}/products`)
        .query({ period: 'TODAY', tillId: hall.till.id })
        .set(bearer(outsider))
        .expect(200)
    ).body as { byAmount: unknown[]; byQty: unknown[] };
    const best = { productId: product.id, qty: '4.000', net: '40000.00' };
    expect(products.byAmount).toMatchObject([best]);
    expect(products.byQty).toMatchObject([best]);

    const status = async (token: string) =>
      (await http().get(`${path}/status`).set(bearer(token)).expect(200)).body as unknown;
    expect(await status(outsider)).toEqual({ concerned: false });
    expect(await status(admin)).toEqual({ concerned: true });
    const plans = app.get(SalesPlansService);
    expect(await plans.concerns(anu, cashierPosition, hall.today)).toBe(true);
    expect(await plans.concerns(dorj, null, hall.today)).toBe(true);
    expect(await plans.concerns(anu, null, hall.today)).toBe(false);
  });

  it('scores the plan and the race in the month’s payroll, and follows a changed plan', async () => {
    await positionItems(cashierPosition, [{ name: 'Уралдаан', source: 'SALES_RACE' }], 422);
    await positionItems(
      cashierPosition,
      [{ name: 'Уралдаан', source: 'SALES_RACE', prizes: ['500', '1500'] }],
      422,
    );
    const cashierItems = await positionItems(cashierPosition, [
      { name: 'Төлөвлөгөө', source: 'SALES_PLAN' },
      { name: 'Уралдаан', source: 'SALES_RACE', prizes: ['1500', '500'] },
    ]);
    expect(cashierItems.map((item) => item.prizes)).toEqual([[], ['1500.00', '500.00']]);
    [planItem, raceItem] = cashierItems.map((item) => item.key) as [string, string];
    [ownItem] = (
      await positionItems(liquorPosition, [{ name: 'Төлөвлөгөө', source: 'SALES_PLAN' }])
    ).map((item) => item.key) as [string];
    await db.execute(
      sql`INSERT INTO payroll_salaries (user_id, effective_month, base_salary, kpi_amount)
          VALUES (${anu}, ${MONTH}, 1000, 2000), (${bat}, ${MONTH}, 1000, 2000),
                 (${dorj}, ${MONTH}, 1000, 1000)`,
    );
    const created = (
      await http()
        .post('/api/v1/payroll/runs')
        .set(bearer(admin))
        .set(idempotency())
        .send({ month: MONTH })
        .expect(201)
    ).body as { id: number };
    let run = await getRun(created.id);
    for (const person of [anu, bat]) {
      expect(itemOf(run, person, planItem)).toMatchObject({
        scorePercent: '100',
        earned: '1000.00',
        basis: { kind: 'SALES_PLAN', plan: { met: true, own: false, percent: '105.26' } },
      });
    }
    // Anu 550 000 after the return, Bat 489 999.99 over both tills.
    expect(itemOf(run, anu, raceItem)).toMatchObject({
      scorePercent: '150',
      earned: '1500.00',
      basis: { kind: 'SALES_RACE', race: { rank: 1, of: 2, prize: '1500.00', final: true } },
    });
    expect(itemOf(run, bat, raceItem)).toMatchObject({ scorePercent: '50', earned: '500.00' });
    // Dorj sold one tugrug less than the plan of their own.
    expect(itemOf(run, dorj, ownItem)).toMatchObject({
      scorePercent: '0',
      earned: '0.00',
      basis: { plan: { met: false, own: true, percent: '99.99', actual: '200000.00' } },
    });

    // The plan goes up: the open month follows at once.
    await save({ amount: '1000000', reason: 'Буцаасан' });
    run = await getRun(created.id);
    expect(itemOf(run, anu, planItem)).toMatchObject({ scorePercent: '0', earned: '0.00' });
    // Back to a draft: nobody is measured by it, so the score waits.
    await save({ amount: '1000000', status: 'DRAFT', reason: 'Дахин бодно' });
    run = await getRun(created.id);
    expect(itemOf(run, anu, planItem)).toMatchObject({
      scorePercent: null,
      basis: { plan: null },
    });
    // A score typed over Bto's own says why.
    const score = (note: string | null, expected: number) =>
      http()
        .put(`/api/v1/payroll/scoring/runs/${created.id}/scores`)
        .set(bearer(admin))
        .send({ scores: [{ itemId: itemOf(run, anu, raceItem).id, scorePercent: '80', note }] })
        .expect(expected);
    await score(null, 422);
    await score('Хоёр өдөр өөр кассанд суусан', 200);
    expect(itemOf(await getRun(created.id), anu, raceItem).earned).toBe('800.00');
  });

  it('never changes the plan of a month whose pay is approved', async () => {
    await db.execute(
      sql`UPDATE payroll_runs SET status = 'APPROVED', approved_at = now(),
                 approved_by = (SELECT id FROM users ORDER BY id LIMIT 1) WHERE month = ${MONTH}`,
    );
    expect((await month()).locked).toBe(true);
    await save({ amount: '800000', reason: 'Хожуу' }, 409);
  });

  it('lets the app role neither remove nor empty the plans', async () => {
    const client = await connectAs('app');
    try {
      for (const table of ['store_sales_plans', 'store_sales_plan_places']) {
        expect(await sqlStateOf(client.query(`DELETE FROM ${table}`))).toBe('42501');
        expect(await sqlStateOf(client.query(`TRUNCATE ${table}`))).toBe('42501');
      }
    } finally {
      await client.end();
    }
  });
});
