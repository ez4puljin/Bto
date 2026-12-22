import type { NestExpressApplication } from '@nestjs/platform-express';
import { businessDate, businessMonthStart } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { RecordMeasuresService } from '../../src/modules/store-kpi/services/record-measures.service';
import { connectAs, createHttpApp } from '../harness/apps';
import { idempotency, type ProductJson } from '../harness/catalog';
import { bearer, customRoleUser, login, seedUser, uniquePhone } from '../harness/identity';
import { expectReconciled } from '../harness/inventory';
import { posActors, posStore, saleDoc, saleEvent } from '../harness/pos';

interface OutageJson {
  warehouseId: number;
  productId: number;
  outAt: string;
  decidable: boolean;
  decision: { id: number; byName: string | null; charged: string[] } | null;
}
interface OverstockJson {
  rows: {
    productId: number;
    onHand: string;
    soldPerDay: string;
    daysLeft: number | null;
    excess: string;
    amount: string | null;
    decisionId: number | null;
    charged: string[];
  }[];
  halls: { warehouseId: number; count: number; amount: string }[];
}
interface MonthJson {
  locked: boolean;
  rows: {
    id: number;
    kind: string;
    productId: number;
    note: string | null;
    facts: Record<string, unknown>;
    charges: { userId: number; amount: string }[];
  }[];
  people: { userId: number; count: number; total: string }[];
}

/**
 * Who answers for a hall's outages and overstock (ADR-0395): the floor organiser closes each as
 * nobody's, many at once, or charges people an amount typed by hand, which comes off the KPI of the
 * month it is decided in. Synthetic data only.
 */
describe('decisions on outages and overstock', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let organiser: string;
  let store: Awaited<ReturnType<typeof posStore>>;
  let shift: string;
  let anu: number;
  let bat: number;
  const http = () => request(app.getHttpServer());
  const month = businessDate().slice(0, 7);

  const phoneOfAnu = uniquePhone();
  const staff = async (
    firstName: string,
    positionId: number,
    phone = uniquePhone(),
  ): Promise<number> =>
    (
      (
        await http()
          .post('/api/v1/hr/staff')
          .set(bearer(admin))
          .set(idempotency())
          .send({
            firstName,
            lastName: 'Stock',
            phone,
            positionId,
            position: null,
            divisionId: null,
            employmentType: 'PERMANENT',
            gender: null,
            employedOn: null,
            scheduleId: null,
            password: 'Position-2026',
          })
          .expect(201)
      ).body as { userId: number }
    ).userId;
  const position = async (name: string, permissions: string[]): Promise<number> =>
    (
      (
        await http()
          .post('/api/v1/hr/positions')
          .set(bearer(admin))
          .send({ name, permissions, grantsAdmin: false })
          .expect(201)
      ).body as { id: number }
    ).id;
  /** The append-only ledger's guard set aside, to make a test's goods older than today. */
  const aged = async (product: ProductJson, days: number) => {
    await sql.query('BEGIN');
    await sql.query('SET LOCAL session_replication_role = replica');
    await sql.query(
      `UPDATE stock_ledger SET posted_at = posted_at - make_interval(days => $2::int)
        WHERE product_id = $1`,
      [product.id, days],
    );
    await sql.query('COMMIT');
  };
  const sell = async (lines: { product: ProductJson; qty: string }[]) => {
    const [outcome] = await store.replay([
      saleEvent(
        saleDoc(
          lines,
          {
            tillCode: store.till.code,
            shiftClientId: shift,
            cashierUserId: store.cashierId,
            number: store.nextNumber(),
          },
          (product) => store.retailPrice(product),
        ),
      ),
    ]);
    expect(outcome?.status).toBe('APPLIED');
  };
  const outages = async (query: Record<string, string> = {}): Promise<OutageJson[]> =>
    (
      (
        await http()
          .get('/api/v1/reports/stock-outs')
          .query({ warehouseId: String(store.store.id), ...query })
          .set(bearer(organiser))
          .expect(200)
      ).body as { rows: OutageJson[] }
    ).rows;
  const overstock = async (query: Record<string, string> = {}): Promise<OverstockJson> =>
    (await http().get('/api/v1/reports/overstock').query(query).set(bearer(organiser)).expect(200))
      .body as OverstockJson;
  const decide = (body: Record<string, unknown>, token = organiser) =>
    http()
      .post('/api/v1/store-kpi/stock-decisions')
      .set(bearer(token))
      .set(idempotency())
      .send({ charges: [], ...body });
  const list = async (query: Record<string, string> = {}): Promise<MonthJson> =>
    (
      await http()
        .get('/api/v1/store-kpi/stock-decisions')
        .query({ month, ...query })
        .set(bearer(organiser))
        .expect(200)
    ).body as MonthJson;
  const cancel = (id: number) =>
    http()
      .post(`/api/v1/store-kpi/stock-decisions/${id}/cancel`)
      .set(bearer(organiser))
      .set(idempotency());
  /** The KPI of a whole counted month worth 100,000. */
  const score = async (userId: number) => {
    const from = businessMonthStart();
    const to = businessDate();
    const [found] = await app.get(RecordMeasuresService).measure([
      {
        userId,
        positionId: 1,
        itemKey: 'stock',
        source: 'STOCK_ORDERING',
        amount: '100000',
        thresholdPercent: '0',
        prizes: [],
        unitCut: null,
        span: { from, to, fullDays: 0, monthDays: Number.parseInt(to.slice(8), 10) },
        share: null,
      },
    ]);
    return { percent: found?.scorePercent?.toFixed(2), basis: found?.basis.charges };
  };
  const countFrom = (kpiFrom: string) =>
    http().put('/api/v1/payroll/kpi-settings').set(bearer(admin)).send({ kpiFrom }).expect(200);
  const outageItem = (row: OutageJson) => ({
    warehouseId: row.warehouseId,
    productId: row.productId,
    outAt: row.outAt,
  });

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('admin');
    admin = (await posActors(app)).admin;
    store = await posStore(app, admin, 'SDC');
    shift = (await store.openShift()).clientId;
    organiser = await customRoleUser(app, admin, ['pos.stockouts.charge']);
    const seller = await position('Худалдагч SDC', ['sales.orders.read']);
    await http()
      .put(`/api/v1/payroll/positions/${seller}`)
      .set(bearer(admin))
      .send({
        baseSalary: '500000',
        items: [
          {
            name: 'Нөөц',
            source: 'STOCK_ORDERING',
            amount: '100000',
            thresholdPercent: '0',
            evaluatorKind: 'AUTO',
            frequency: 'MONTHLY',
          },
        ],
      })
      .expect(200);
    anu = await staff('Ану', seller, phoneOfAnu);
    bat = await staff('Бат', seller);
    await http()
      .put(`/api/v1/payroll/positions/${seller}/salaries`)
      .set(bearer(admin))
      .send({ effective: 'THIS_MONTH' })
      .expect(200);
    // Ану's own KPI amount is twice the position's: a charge still takes the tugrik typed.
    await http()
      .put(`/api/v1/payroll/terms/${anu}/salary`)
      .set(bearer(admin))
      .send({ baseSalary: '500000', kpiAmount: '200000', effective: 'THIS_MONTH' })
      .expect(200);
    await countFrom(businessDate());
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  it('charges an outage by the amounts typed, closes many as nobody’s, and takes one back', async () => {
    const [milk, bread, cake] = [
      await store.product('9401', 'Сүү', '1000', '2'),
      await store.product('9402', 'Талх', '1000', '1'),
      await store.product('9403', 'Бялуу', '1000', '1'),
    ];
    await sell([
      { product: milk, qty: '2' },
      { product: bread, qty: '1' },
      { product: cake, qty: '1' },
    ]);
    const open = await outages({ undecided: 'true' });
    expect(open.map((row) => row.productId).sort()).toEqual(
      [milk, bread, cake].map((product) => product.id).sort(),
    );
    const of = (product: ProductJson) => open.find((row) => row.productId === product.id)!;
    expect(of(milk)).toMatchObject({ decidable: true, decision: null });

    const people = (
      await http()
        .get('/api/v1/store-kpi/stock-decisions/people')
        .set(bearer(organiser))
        .expect(200)
    ).body as { userId: number; atStake: string; charged: string }[];
    expect(people.map((person) => person.userId).sort()).toEqual([anu, bat].sort());
    expect(people[0]).toMatchObject({ charged: '0.00' });

    await decide({
      kind: 'OUTAGE',
      items: [outageItem(of(milk))],
      charges: [
        { userId: anu, amount: '30000' },
        { userId: bat, amount: '5000' },
      ],
      note: 'Захиалаагүй',
    }).expect(200, { skipped: 0 });
    // The two others at once, and the one already decided is passed over.
    await decide({ kind: 'OUTAGE', items: open.map(outageItem) }).expect(200, { skipped: 1 });
    await decide({ kind: 'OUTAGE', items: open.map(outageItem) }).expect(409);
    expect(await outages({ undecided: 'true' })).toEqual([]);
    const decided = (await outages({ view: 'history' })).find((row) => row.productId === milk.id);
    expect(decided?.decision?.charged).toHaveLength(2);

    expect(await score(anu)).toEqual({
      percent: '70.00',
      basis: { outages: 1, overstock: 0, total: '30000.00' },
    });
    const charged = await list();
    expect(charged.rows).toHaveLength(1);
    expect(charged.rows[0]).toMatchObject({ kind: 'OUTAGE', note: 'Захиалаагүй' });
    expect(charged.people).toMatchObject([
      { userId: anu, count: 1, total: '30000.00' },
      { userId: bat, count: 1, total: '5000.00' },
    ]);
    expect((await list({ charged: 'false' })).rows).toHaveLength(3);

    // «Миний KPI»: Ану sees her own charge and what the month stands at, and nothing of Бат's.
    const { accessToken } = await login(app, {
      username: phoneOfAnu,
      phone: phoneOfAnu,
      password: 'Position-2026',
    });
    const mine = await http()
      .get('/api/v1/store-kpi/stock-decisions/mine')
      .query({ month })
      .set(bearer(accessToken))
      .expect(200);
    expect(mine.body).toHaveLength(1);
    expect(mine.body).toMatchObject([
      { kind: 'OUTAGE', productName: 'Сүү', amount: '30000.00', note: 'Захиалаагүй' },
    ]);
    const kpi = (
      await http()
        .get('/api/v1/payroll/me/kpi')
        .query({ month })
        .set(bearer(accessToken))
        .expect(200)
    ).body as { approved: boolean; amount: string; earned: string; items: unknown[] };
    expect(kpi).toMatchObject({ approved: false, amount: '200000.00' });
    expect(kpi.items).toMatchObject([
      { source: 'STOCK_ORDERING', earned: kpi.earned, basis: { charges: { outages: 1 } } },
    ]);
    // What the counted days are worth is all the month can lose, 30,000 at most.
    const { atStake } = people.find((person) => person.userId === anu)!;
    const position = people.find((person) => person.userId === bat)!;
    expect(Number.parseFloat(atStake)).toBeCloseTo(Number.parseFloat(position.atStake) * 2, 1);
    const lost = Math.min(30_000, Number.parseFloat(atStake));
    expect(Math.abs(200_000 - lost - Number.parseFloat(kpi.earned))).toBeLessThan(20);

    await cancel(charged.rows[0]!.id).expect(204);
    await cancel(charged.rows[0]!.id).expect(404);
    expect((await score(anu)).percent).toBe('100.00');
    expect((await outages({ undecided: 'true' })).map((row) => row.productId)).toEqual([milk.id]);
  });

  it('lists what will not sell out in 60 days once it stood two weeks, until new goods come', async () => {
    const [slow, never, fresh, quick] = [
      await store.product('9411', 'Удаан', '1000', '100'),
      await store.product('9412', 'Зарагдаагүй', '2000', '10'),
      await store.product('9413', 'Шинэ', '1000', '500'),
      await store.product('9414', 'Хурдан', '1000', '60'),
    ];
    for (const product of [slow, never, quick]) await aged(product, 40);
    await sell([
      { product: slow, qty: '30' },
      { product: quick, qty: '30' },
    ]);
    // 30 sold in 30 days: 70 left is ten more than 60 days sell; 30 left is fine.
    const report = await overstock();
    expect(report.rows.map((row) => row.productId)).toEqual([never.id, slow.id]);
    expect(fresh.id).toBeGreaterThan(0);
    expect(report.rows[0]).toMatchObject({ daysLeft: null, excess: '10.000', amount: '20000.00' });
    expect(report.rows[1]).toMatchObject({
      onHand: '70.000',
      soldPerDay: '1.000',
      daysLeft: 70,
      excess: '10.000',
      amount: '10000.00',
    });
    expect(report.halls).toMatchObject([
      { warehouseId: store.store.id, count: 2, amount: '30000.00' },
    ]);

    const item = (product: ProductJson) => ({
      warehouseId: store.store.id,
      productId: product.id,
    });
    await decide({
      kind: 'OVERSTOCK',
      items: [item(slow)],
      charges: [{ userId: bat, amount: '250000' }],
    }).expect(200);
    await decide({ kind: 'OVERSTOCK', items: [item(slow), item(never), item(quick)] }).expect(200, {
      skipped: 2,
    });
    expect((await overstock()).rows).toEqual([]);
    const decided = (await overstock({ decided: 'true' })).rows;
    expect(decided.find((row) => row.productId === slow.id)?.charged).toHaveLength(1);
    // More than the KPI is worth takes all of it and no more.
    expect(await score(bat)).toMatchObject({ percent: '0.00', basis: { total: '100000.00' } });
    expect((await list()).rows[0]).toMatchObject({ facts: { excess: '10.000' } });
  });

  it('refuses what is no outage, a charge on many, an unknown person and an approved month', async () => {
    const [juice, tea] = [
      await store.product('9421', 'Жүүс', '1000', '1'),
      await store.product('9422', 'Цай', '1000', '1'),
    ];
    await sell([
      { product: juice, qty: '1' },
      { product: tea, qty: '1' },
    ]);
    const open = (await outages({ undecided: 'true' })).filter((row) =>
      [juice.id, tea.id].includes(row.productId),
    );
    const [first] = open.map(outageItem);
    const charges = [{ userId: anu, amount: '1000' }];
    await decide({
      kind: 'OUTAGE',
      items: [{ ...first, outAt: '2026-01-01T00:00:00.000000Z' }],
    }).expect(409);
    await decide({ kind: 'OUTAGE', items: open.map(outageItem), charges }).expect(422);
    await decide({ kind: 'OUTAGE', items: [first], charges: [...charges, ...charges] }).expect(422);
    await decide({
      kind: 'OUTAGE',
      items: [first],
      charges: [{ userId: 999999, amount: '1' }],
    }).expect(404);
    await decide({
      kind: 'OUTAGE',
      items: [first],
      charges: [{ userId: anu, amount: '0' }],
    }).expect(422);
    const seller = (await login(app, await seedUser(app, { roles: ['SELLER'] }))).accessToken;
    await decide({ kind: 'OUTAGE', items: [first] }, seller).expect(403);

    // Before the first counted day an outage is nobody's.
    await countFrom('2099-01-01');
    expect(await outages({ undecided: 'true' })).toEqual([]);
    await decide({ kind: 'OUTAGE', items: [first] }).expect(409);
    await countFrom(businessDate());

    await sql.query('BEGIN');
    await sql.query('SET LOCAL session_replication_role = replica');
    await sql.query(
      `INSERT INTO payroll_runs (month, status, settings, created_by, approved_at, approved_by)
       VALUES ($1, 'APPROVED', '{}', $2, now(), $2)`,
      [month, anu],
    );
    await sql.query('COMMIT');
    await decide({ kind: 'OUTAGE', items: [first], charges }).expect(409);
    // Nobody pays for this one, so an approved month does not stop it.
    await decide({ kind: 'OUTAGE', items: [first] }).expect(200);
    expect((await list()).locked).toBe(true);
    expect((await score(anu)).percent).toBe('100.00');
  });
});
