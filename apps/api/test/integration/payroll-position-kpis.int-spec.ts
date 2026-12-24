import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { connectAs, createHttpApp, sqlStateOf } from '../harness/apps';
import { idempotency } from '../harness/catalog';
import { bearer, login, seedUser, uniquePhone } from '../harness/identity';

interface ItemJson {
  key: string;
  name: string;
  amount: string;
  thresholdPercent: string;
  evaluatorKind: string;
  evaluatorUserId: number | null;
  frequency: string;
  rule: string;
}
interface PositionPayJson {
  positionId: number;
  employeeCount: number;
  baseSalary: string;
  kpiMonthlyTotal: string;
  monthlyTotal: string;
  monthlyRun: boolean;
  items: ItemJson[];
}
interface LineItemJson {
  id: number;
  key: string;
  name: string;
  amount: string;
  scorePercent: string | null;
  earned: string;
  thresholdPercent: string | null;
  evaluatorKind: string | null;
  evaluatorName: string | null;
  frequency: string;
  rule: string;
}
interface LineJson {
  userId: number;
  items: LineItemJson[];
  kpiTotal: string;
  gross: string;
}
interface RunJson {
  id: number;
  lines: LineJson[];
}
interface TermsJson {
  baseSalary: string;
  kpiAmount: string;
  nextBaseSalary: string | null;
  nextKpiAmount: string | null;
}

/**
 * A position's pay definition (ADR-0378): base salary and any number of KPI items with their own
 * threshold, evaluator and frequency; a run splits the employee's KPI amount over the items, an
 * item below its threshold earns nothing, a quarterly item joins the run that closes the quarter,
 * and the definition reaches salaries only when HR applies it.
 */
describe('payroll: a position’s KPI definitions', () => {
  let app: NestExpressApplication;
  let db: Db;
  let admin: string;
  let office: string;
  let positionId: number;
  let emptyPositionId: number;
  let managerId: number;
  let anna: number;
  let bold: number;
  const http = () => request(app.getHttpServer());
  const api = (path: string) => `/api/v1/payroll${path}`;
  // Past months no other suite makes a run for; December closes a quarter.
  const MONTH = '2024-11';
  const QUARTER_END = '2024-12';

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
  const staff = async (firstName: string, toPosition: number): Promise<number> =>
    (
      (
        await http()
          .post('/api/v1/hr/staff')
          .set(bearer(admin))
          .set(idempotency())
          .send({
            firstName,
            lastName: 'Kpi',
            phone: uniquePhone(),
            positionId: toPosition,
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
  const item = (over: Record<string, unknown>) => ({
    name: 'KPI',
    source: 'MANUAL',
    amount: '100000',
    thresholdPercent: '0',
    evaluatorKind: 'MANAGER',
    frequency: 'MONTHLY',
    ...over,
  });
  /** A stored item as a client sends it back: its key and its terms, nothing read-only. */
  const back = (entry: ItemJson, over: Record<string, unknown> = {}) => ({
    key: entry.key,
    name: entry.name,
    source: 'MANUAL',
    amount: entry.amount,
    thresholdPercent: entry.thresholdPercent,
    evaluatorKind: entry.evaluatorKind,
    evaluatorUserId: entry.evaluatorUserId,
    frequency: entry.frequency,
    rule: entry.rule,
    ...over,
  });
  const run = async (id: number): Promise<RunJson> =>
    (
      await http()
        .get(api(`/runs/${id}`))
        .set(bearer(admin))
        .expect(200)
    ).body as RunJson;
  const lineOf = (detail: RunJson, userId: number): LineJson => {
    const line = detail.lines.find((entry) => entry.userId === userId);
    if (!line) throw new Error(`no line for ${userId}`);
    return line;
  };
  const score = (runId: number, itemId: number, scorePercent: string, note?: string) =>
    http()
      .put(api(`/scoring/runs/${runId}/scores`))
      .set(bearer(admin))
      .send({ scores: [{ itemId, scorePercent, note }] })
      .expect(200);

  beforeAll(async () => {
    app = await createHttpApp();
    db = app.get<Db>(DB);
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    office = (await login(app, await seedUser(app, { roles: ['OFFICE'] }))).accessToken;
    const stamp = Date.now().toString(36);
    positionId = await position(`Ахлах кассчин ${stamp}`);
    emptyPositionId = await position(`Хоосон ${stamp}`);
    managerId = (await seedUser(app)).id;
    anna = await staff('Anna', positionId);
    bold = await staff('Bold', positionId);
  });
  afterAll(async () => {
    await app.close();
  });

  it('keeps a base salary and any number of KPI items on a position, under the payroll rights', async () => {
    await http().get(api('/positions')).set(bearer(office)).expect(403);
    await http()
      .put(api(`/positions/${positionId}`))
      .set(bearer(office))
      .send({ baseSalary: '1', items: [] })
      .expect(403);
    await http()
      .put(api('/positions/999999999'))
      .set(bearer(admin))
      .send({ baseSalary: '1', items: [] })
      .expect(404);

    // No limit on the number of items (the old sheets stopped at 30).
    const many = (
      await http()
        .put(api(`/positions/${positionId}`))
        .set(bearer(admin))
        .send({
          baseSalary: '1000000',
          items: Array.from({ length: 35 }, (_, index) => item({ name: `KPI ${index + 1}` })),
        })
        .expect(200)
    ).body as PositionPayJson;
    expect(many.items).toHaveLength(35);
    expect(many.kpiMonthlyTotal).toBe('3500000.00');

    for (const bad of [
      item({ evaluatorKind: 'USER' }),
      item({ evaluatorKind: 'USER', evaluatorUserId: 999999999 }),
      item({ source: 'ATTENDANCE', evaluatorKind: 'MANAGER' }),
      item({ evaluatorKind: 'AUTO' }),
      item({ thresholdPercent: '101' }),
      item({ frequency: 'HOURLY' }),
      item({ key: 'kpi' }),
      item({ name: '  ' }),
      item({ amount: '-5' }),
      item({ amount: '0' }),
      item({ source: 'ATTENDANCE', evaluatorKind: 'AUTO', frequency: 'QUARTERLY' }),
    ]) {
      await http()
        .put(api(`/positions/${positionId}`))
        .set(bearer(admin))
        .send({ baseSalary: '1000000', items: [bad] })
        .expect(422);
    }
    await http()
      .put(api(`/positions/${positionId}`))
      .set(bearer(admin))
      .send({
        baseSalary: '1000000',
        items: [
          item({ source: 'ATTENDANCE', evaluatorKind: 'AUTO' }),
          item({ source: 'ATTENDANCE', evaluatorKind: 'AUTO' }),
        ],
      })
      .expect(422);

    const saved = (
      await http()
        .put(api(`/positions/${positionId}`))
        .set(bearer(admin))
        .send({
          baseSalary: '1000000',
          items: [
            item({ name: 'Борлуулалт', amount: '200000', thresholdPercent: '80' }),
            item({
              name: 'Цэвэр байдал',
              amount: '100000',
              evaluatorKind: 'USER',
              evaluatorUserId: managerId,
              // Scored every week, paid every month like a monthly item.
              frequency: 'WEEKLY',
            }),
            item({
              name: 'Улирлын үнэлгээ',
              amount: '150000',
              thresholdPercent: '50',
              frequency: 'QUARTERLY',
            }),
          ],
        })
        .expect(200)
    ).body as PositionPayJson;
    expect(saved).toMatchObject({
      positionId,
      employeeCount: 2,
      baseSalary: '1000000.00',
      // The quarterly item is not part of a month's KPI amount.
      kpiMonthlyTotal: '300000.00',
      monthlyTotal: '1300000.00',
    });
    expect(
      saved.items.map((entry) => [entry.name, entry.thresholdPercent, entry.frequency]),
    ).toEqual([
      ['Борлуулалт', '80', 'MONTHLY'],
      ['Цэвэр байдал', '0', 'WEEKLY'],
      ['Улирлын үнэлгээ', '50', 'QUARTERLY'],
    ]);
    expect(saved.items[1]).toMatchObject({ evaluatorKind: 'USER', evaluatorUserId: managerId });
    expect(saved.items.every((entry) => entry.rule === 'SCORE')).toBe(true);

    // A second save with the keys sent back keeps them: a payslip's item is found by its key.
    const again = (
      await http()
        .put(api(`/positions/${positionId}`))
        .set(bearer(admin))
        .send({ baseSalary: saved.baseSalary, items: saved.items.map((entry) => back(entry)) })
        .expect(200)
    ).body as PositionPayJson;
    expect(again.items.map((entry) => entry.key)).toEqual(saved.items.map((entry) => entry.key));

    const listed = (await http().get(api('/positions')).set(bearer(admin)).expect(200))
      .body as PositionPayJson[];
    expect(listed.find((row) => row.positionId === emptyPositionId)).toMatchObject({
      baseSalary: '0.00',
      items: [],
      monthlyTotal: '0.00',
    });

    // The audit names the items, never an amount; the definition is never deleted.
    const asApp = await connectAs('app');
    try {
      const audit = await asApp.query<{ after: unknown }>(
        `SELECT after FROM audit_log WHERE entity = 'payroll_position_kpi' AND entity_id = $1`,
        [String(positionId)],
      );
      expect(audit.rowCount).toBe(3);
      expect(JSON.stringify(audit.rows)).not.toMatch(/1000000|200000|150000/);
      expect(
        await sqlStateOf(
          asApp.query('DELETE FROM payroll_position_kpis WHERE position_id = $1', [positionId]),
        ),
      ).toBe('42501');
    } finally {
      await asApp.end();
    }
  });

  it('names a direct manager on the card: another employee, never a circle', async () => {
    const set = (userId: number, managerUserId: number | null) =>
      http().put(`/api/v1/hr/staff/${userId}/manager`).set(bearer(admin)).send({ managerUserId });
    await set(anna, anna).expect(422);
    await set(anna, 999999999).expect(422);
    // A body without the field is not «nobody».
    await http().put(`/api/v1/hr/staff/${anna}/manager`).set(bearer(admin)).send({}).expect(422);
    await http()
      .put(`/api/v1/hr/staff/${anna}/manager`)
      .set(bearer(office))
      .send({ managerUserId: managerId })
      .expect(403);
    const saved = await set(anna, managerId).expect(200);
    expect(saved.body).toMatchObject({ userId: anna, managerUserId: managerId });
    expect((saved.body as { managerName: string | null }).managerName).toEqual(expect.any(String));
    // Anna reports to the manager, so the manager cannot report to Anna.
    await set(managerId, anna).expect(422);
    const cleared = await set(bold, null).expect(200);
    expect(cleared.body).toMatchObject({ userId: bold, managerUserId: null, managerName: null });
  });

  it('splits the KPI amount over the position’s items and pays nothing below a threshold', async () => {
    // Anna's salary is the position's; Bold's own KPI amount is 10 % higher.
    await db.execute(
      sql`INSERT INTO payroll_salaries (user_id, effective_month, base_salary, kpi_amount)
          VALUES (${anna}, ${MONTH}, 1000000, 300000), (${bold}, ${MONTH}, 1000000, 330000)`,
    );
    const created = (
      await http()
        .post(api('/runs'))
        .set(bearer(admin))
        .set(idempotency())
        .send({ month: MONTH })
        .expect(201)
    ).body as RunJson;
    const annaLine = lineOf(created, anna);
    expect(
      annaLine.items.map((entry) => [entry.name, entry.amount, entry.thresholdPercent]),
    ).toEqual([
      ['Борлуулалт', '200000.00', '80'],
      ['Цэвэр байдал', '100000.00', '0'],
    ]);
    // Nobody scored yet: the items earn nothing, and each knows who scores it.
    expect(annaLine.items.every((entry) => entry.scorePercent === null)).toBe(true);
    expect(annaLine.kpiTotal).toBe('0.00');
    expect(annaLine.items.map((entry) => entry.evaluatorKind)).toEqual(['MANAGER', 'USER']);
    expect(annaLine.items[0]?.evaluatorName).toEqual(expect.any(String));
    expect(annaLine.items[0]?.evaluatorName).toBe(annaLine.items[1]?.evaluatorName);
    const boldLine = lineOf(created, bold);
    expect(boldLine.items.map((entry) => entry.amount)).toEqual(['220000.00', '110000.00']);
    // Bold has no direct manager on the card.
    expect(boldLine.items[0]).toMatchObject({ evaluatorKind: 'MANAGER', evaluatorName: null });

    const [sales, tidy] = annaLine.items;
    if (!sales || !tidy) throw new Error('two items expected');
    await score(created.id, sales.id, '79.99');
    // A weekly item is scored by its ratings (ADR-0385); a hand score over them says why.
    await http()
      .put(api(`/scoring/runs/${created.id}/scores`))
      .set(bearer(admin))
      .send({ scores: [{ itemId: tidy.id, scorePercent: '50' }] })
      .expect(422);
    await score(created.id, tidy.id, '50', 'Үнэлгээгүй сар');
    let line = lineOf(await run(created.id), anna);
    expect(line.items.map((entry) => entry.earned)).toEqual(['0.00', '50000.00']);
    expect(line.kpiTotal).toBe('50000.00');
    expect(line.gross).toBe('1050000.00');

    await score(created.id, sales.id, '80');
    line = lineOf(await run(created.id), anna);
    expect(line.items[0]).toMatchObject({ scorePercent: '80', earned: '160000.00' });
    expect(line.kpiTotal).toBe('210000.00');

    await score(created.id, sales.id, '100');
    line = lineOf(await run(created.id), anna);
    expect(line.items[0]?.earned).toBe('200000.00');
    // Above 100 % is not a score.
    await http()
      .put(api(`/scoring/runs/${created.id}/scores`))
      .set(bearer(admin))
      .send({ scores: [{ itemId: sales.id, scorePercent: '120' }] })
      .expect(422);

    // The scorer's view carries the threshold and the evaluator, and no amount.
    const scoring = await http()
      .get(api(`/scoring/runs/${created.id}`))
      .set(bearer(admin))
      .expect(200);
    const scored = (
      scoring.body as { lines: { userId: number; items: Record<string, unknown>[] }[] }
    ).lines.find((entry) => entry.userId === anna);
    expect(scored?.items[0]).toMatchObject({ thresholdPercent: '80', evaluatorKind: 'MANAGER' });
    expect(JSON.stringify(scoring.body)).not.toMatch(/200000|1000000/);

    // A change of the position reaches the draft through a refresh; a kept key keeps its score.
    const current = (
      await http()
        .get(api(`/positions/${positionId}`))
        .set(bearer(admin))
        .expect(200)
    ).body as PositionPayJson;
    await http()
      .put(api(`/positions/${positionId}`))
      .set(bearer(admin))
      .send({
        baseSalary: current.baseSalary,
        items: current.items.map((entry) =>
          back(entry, entry.name === 'Борлуулалт' ? { thresholdPercent: '100' } : {}),
        ),
      })
      .expect(200);
    expect(lineOf(await run(created.id), anna).items[0]?.thresholdPercent).toBe('80');
    await http()
      .post(api(`/runs/${created.id}/recompute`))
      .set(bearer(admin))
      .send({ refreshTerms: true })
      .expect(200);
    line = lineOf(await run(created.id), anna);
    expect(line.items[0]).toMatchObject({
      thresholdPercent: '100',
      scorePercent: '100',
      earned: '200000.00',
    });
    await score(created.id, sales.id, '99');
    expect(lineOf(await run(created.id), anna).items[0]?.earned).toBe('0.00');
  });

  it('adds a quarterly item to the run that closes the quarter', async () => {
    const created = (
      await http()
        .post(api('/runs'))
        .set(bearer(admin))
        .set(idempotency())
        .send({ month: QUARTER_END })
        .expect(201)
    ).body as RunJson;
    const line = lineOf(created, anna);
    expect(line.items.map((entry) => [entry.name, entry.amount, entry.frequency])).toEqual([
      ['Борлуулалт', '200000.00', 'MONTHLY'],
      ['Цэвэр байдал', '100000.00', 'WEEKLY'],
      ['Улирлын үнэлгээ', '150000.00', 'QUARTERLY'],
    ]);
    const quarterly = line.items[2];
    if (!quarterly) throw new Error('the quarterly item is missing');
    await score(created.id, quarterly.id, '49');
    expect(lineOf(await run(created.id), anna).items[2]?.earned).toBe('0.00');
    await score(created.id, quarterly.id, '60');
    expect(lineOf(await run(created.id), anna).items[2]?.earned).toBe('90000.00');
  });

  it('takes the holders of a position paid outside the month off every open run (ADR-0400)', async () => {
    const definition = (
      await http()
        .get(api(`/positions/${positionId}`))
        .set(bearer(admin))
        .expect(200)
    ).body as PositionPayJson;
    expect(definition.monthlyRun).toBe(true);
    const save = async (over: Record<string, unknown>) =>
      (
        await http()
          .put(api(`/positions/${positionId}`))
          .set(bearer(admin))
          .send({
            baseSalary: definition.baseSalary,
            items: definition.items.map((entry) => back(entry)),
            ...over,
          })
          .expect(200)
      ).body as PositionPayJson;
    const runs = (await http().get(api('/runs')).set(bearer(admin)).expect(200)).body as {
      id: number;
      month: string;
    }[];
    const idOf = (month: string): number => {
      const found = runs.find((entry) => entry.month === month);
      if (!found) throw new Error(`no run of ${month}`);
      return found.id;
    };
    const holders = async (runId: number) =>
      (await run(runId)).lines
        .map((entry) => entry.userId)
        .filter((userId) => userId === anna || userId === bold)
        .sort((a, b) => a - b);
    const both = [anna, bold].sort((a, b) => a - b);
    expect(await holders(idOf(MONTH))).toEqual(both);

    // An approved month never changes.
    await db.execute(sql`UPDATE payroll_runs
        SET status = 'APPROVED', submitted_by = ${managerId}, submitted_at = now(),
            approved_by = ${managerId}, approved_at = now()
      WHERE id = ${idOf(QUARTER_END)}`);
    // A run under review goes back to HR: it is not what was sent any more.
    await db.execute(sql`UPDATE payroll_runs
        SET status = 'REVIEW', submitted_by = ${managerId}, submitted_at = now()
      WHERE id = ${idOf(MONTH)}`);
    expect((await save({ monthlyRun: false })).monthlyRun).toBe(false);
    expect(await holders(idOf(MONTH))).toEqual([]);
    expect(await run(idOf(MONTH))).toMatchObject({ status: 'DRAFT' });
    expect(await holders(idOf(QUARTER_END))).toEqual(both);
    const terms = await http()
      .get(api(`/terms/${anna}`))
      .set(bearer(admin))
      .expect(200);
    expect(terms.body).toMatchObject({ active: true, onMonthlyRun: false });

    // Neither a refresh of the terms nor a save without the field brings them back.
    await http()
      .post(api(`/runs/${idOf(MONTH)}/recompute`))
      .set(bearer(admin))
      .send({ refreshTerms: true })
      .expect(200);
    expect(await holders(idOf(MONTH))).toEqual([]);
    expect((await save({})).monthlyRun).toBe(false);
    expect(await holders(idOf(MONTH))).toEqual([]);

    // Their KPIs still stand on their own page.
    const { rows } = await db.execute<{ username: string; phone: string }>(
      sql`SELECT username, phone FROM users WHERE id = ${anna}`,
    );
    const mine = await login(app, { ...rows[0]!, password: 'Position-2026' });
    const kpis = await http()
      .get(api(`/me/kpi?month=${MONTH}`))
      .set(bearer(mine.accessToken))
      .expect(200);
    expect((kpis.body as { items: unknown[] }).items).toHaveLength(2);

    // Back on the run: the lines come again, computed.
    expect((await save({ monthlyRun: true })).monthlyRun).toBe(true);
    expect(await holders(idOf(MONTH))).toEqual(both);
    expect(lineOf(await run(idOf(MONTH)), anna).gross).toBe('1000000.00');
  });

  it('gives the holders the position’s amounts only when HR applies them', async () => {
    const terms = async (userId: number): Promise<TermsJson> =>
      (
        await http()
          .get(api(`/terms/${userId}`))
          .set(bearer(admin))
          .expect(200)
      ).body as TermsJson;
    // Saving the definition changed nobody's salary.
    expect(await terms(bold)).toMatchObject({ kpiAmount: '330000.00', nextKpiAmount: null });
    await http()
      .put(api(`/positions/${positionId}/salaries`))
      .set(bearer(office))
      .send({ effective: 'NEXT_MONTH' })
      .expect(403);
    await http()
      .put(api(`/positions/${emptyPositionId}/salaries`))
      .set(bearer(admin))
      .send({ effective: 'NEXT_MONTH' })
      .expect(409);
    const applied = await http()
      .put(api(`/positions/${positionId}/salaries`))
      .set(bearer(admin))
      .send({ effective: 'NEXT_MONTH' })
      .expect(200);
    expect(applied.body).toMatchObject({ applied: 2, position: { positionId } });
    for (const userId of [anna, bold]) {
      expect(await terms(userId)).toMatchObject({
        nextBaseSalary: '1000000.00',
        nextKpiAmount: '300000.00',
      });
    }
    expect(await terms(bold)).toMatchObject({ kpiAmount: '330000.00' });

    // A position with a base salary and no monthly KPI item leaves each holder's own KPI amount.
    const chimeg = await staff('Chimeg', emptyPositionId);
    await db.execute(
      sql`INSERT INTO payroll_salaries (user_id, effective_month, base_salary, kpi_amount)
          VALUES (${chimeg}, ${MONTH}, 500000, 70000)`,
    );
    await http()
      .put(api(`/positions/${emptyPositionId}`))
      .set(bearer(admin))
      .send({ baseSalary: '900000', items: [] })
      .expect(200);
    await http()
      .put(api(`/positions/${emptyPositionId}/salaries`))
      .set(bearer(admin))
      .send({ effective: 'NEXT_MONTH' })
      .expect(200);
    expect(await terms(chimeg)).toMatchObject({
      baseSalary: '500000.00',
      nextBaseSalary: '900000.00',
      nextKpiAmount: '70000.00',
    });
  });
});
