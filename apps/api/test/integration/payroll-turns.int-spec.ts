import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { businessDate } from '@tugeel/shared/time';
import { sql } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { inTransaction } from '../../src/common/db/transaction';
import { systemActor } from '../../src/modules/identity';
import { PayrollSourceDeductionsService } from '../../src/modules/payroll';
import { connectAs, createHttpApp, sqlStateOf } from '../harness/apps';
import { idempotency } from '../harness/catalog';
import { bearer, customRoleUser, login, type SeededUser, uniquePhone } from '../harness/identity';
import { posActors, posStore } from '../harness/pos';

interface ItemJson {
  id: number;
  key: string;
  scorePercent: string | null;
  earned: string;
  basis: { plan?: Record<string, unknown> | null; from: string | null; to: string } | null;
}
interface LineJson {
  id: number;
  runId: number;
  kind: string;
  month: string;
  turnFrom: string | null;
  turnTo: string | null;
  userId: number;
  baseSalary: string;
  kpiTotal: string;
  gross: string;
  siBase: string;
  employeeSi: string;
  pitCredit: string;
  pit: string;
  advance: string;
  deductionsCount: string;
  carried: string;
  net: string;
  unscoredCount: number;
  items: ItemJson[];
}
interface RunJson {
  id: number;
  kind: string;
  month: string;
  status: string;
  turn: { userId: number; fullName: string; from: string; to: string; days: number } | null;
  handoverCounts: { id: number; day: string; finished: boolean }[];
  lines: LineJson[];
}

/**
 * «Ээлжийн тооцоо» (ADR-0402): the holders of a position paid outside the month are paid when a
 * handover stocktake ends their turn, the whole salary and the whole KPI amount each time.
 * Synthetic data only.
 */
describe('payroll: the pay of one turn', () => {
  let app: NestExpressApplication;
  let db: Db;
  let sources: PayrollSourceDeductionsService;
  let admin: string;
  let hall: Awaited<ReturnType<typeof posStore>>;
  let shiftId: number;
  let liquorPosition: number;
  let bossId: number;
  let bossToken: string;
  let dorj: SeededUser;
  let enkh: SeededUser;
  let monthly: SeededUser;
  let planItem: string;
  let orderItem: string;
  let first: RunJson;
  // A month long over that no other payroll suite uses.
  const MONTH = '2025-08';
  const http = () => request(app.getHttpServer());
  const api = (path: string) => `/api/v1/payroll${path}`;
  const actor = systemActor('payroll turns integration');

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
  const staff = async (firstName: string, positionId: number): Promise<SeededUser> => {
    const phone = uniquePhone();
    const password = 'Turns-2026';
    const { userId } = (
      await http()
        .post('/api/v1/hr/staff')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          firstName,
          lastName: 'Turn',
          phone,
          positionId,
          position: null,
          divisionId: null,
          employmentType: 'PERMANENT',
          gender: null,
          employedOn: null,
          scheduleId: null,
          password,
        })
        .expect(201)
    ).body as { userId: number };
    return { id: userId, username: phone, phone, password };
  };
  const sold = (cashierUserId: number, day: string, total: string) =>
    db.execute(
      sql`INSERT INTO pos_sales (client_id, edge_node_id, till_id, shift_id, cashier_user_id, number,
                                 kind, sold_at, sold_day, subtotal, discount_total, total, vat_total)
          VALUES (${randomUUID()}, ${hall.node.id}, ${hall.till.id}, ${shiftId}, ${cashierUserId},
                  ${randomUUID().slice(0, 18)}, 'SALE', ${`${day}T21:30:00+08:00`}, ${day},
                  ${total}, 0, ${total}, 0)`,
    );
  const punch = (userId: number, date: string) =>
    http()
      .post('/api/v1/hr/attendance/events')
      .set(bearer(admin))
      .send({
        userId,
        kind: 'IN',
        at: new Date(`${date}T09:00:00+08:00`).toISOString(),
        note: 'Тест',
      })
      .expect(201);
  const open = (body: Record<string, unknown>, expected = 201, token = admin) =>
    http()
      .post(api('/turns'))
      .set(bearer(token))
      .set(idempotency())
      .send({ userId: dorj.id, ...body })
      .expect(expected);
  const getRun = async (id: number): Promise<RunJson> =>
    (
      await http()
        .get(api(`/runs/${id}`))
        .set(bearer(admin))
        .expect(200)
    ).body as RunJson;
  const act = (id: number, action: string, expected = 200, body: Record<string, unknown> = {}) =>
    http()
      .post(api(`/runs/${id}/${action}`))
      .set(bearer(admin))
      .send(body)
      .expect(expected);
  const lineOf = (run: RunJson): LineJson => {
    expect(run.lines).toHaveLength(1);
    return run.lines[0]!;
  };
  const itemOf = (run: RunJson, key: string): ItemJson => {
    const found = lineOf(run).items.find((item) => item.key === key);
    if (!found) throw new Error(`no item ${key}`);
    return found;
  };
  const score = (run: RunJson, key: string, scorePercent: string) =>
    http()
      .put(api(`/scoring/runs/${run.id}/scores`))
      .set(bearer(admin))
      .send({ scores: [{ itemId: itemOf(run, key).id, scorePercent, note: 'Гараар' }] })
      .expect(200);
  const rate = (date: string, outcome: string, expected = 200) =>
    http()
      .put(api('/ratings'))
      .set(bearer(bossToken))
      .send({ ratings: [{ userId: dorj.id, itemKey: orderItem, date, outcome, comment: 'Тест' }] })
      .expect(expected);
  const advance = async (amount: string, month = MONTH): Promise<number> =>
    (
      (
        await http()
          .post(api('/advances'))
          .set(bearer(admin))
          .set(idempotency())
          .send({ userId: dorj.id, month, amount, paidOn: `${MONTH}-05` })
          .expect(201)
      ).body as { id: number }
    ).id;
  const shortage = (key: string, amount: string, month: string, userId = dorj.id) =>
    inTransaction(db, (tx) =>
      sources.recordInTx(tx, actor, {
        sourceKind: 'STOCK_COUNT',
        sourceKey: key,
        sourceReference: key.toUpperCase(),
        requestedMonth: month,
        allocations: [{ userId, amount }],
      }),
    );

  beforeAll(async () => {
    app = await createHttpApp();
    db = app.get<Db>(DB);
    sources = app.get(PayrollSourceDeductionsService);
    admin = (await posActors(app)).admin;
    hall = await posStore(app, admin, 'PLT');
    shiftId = (await hall.openShift()).shift.id;
    const stamp = Date.now().toString(36);
    liquorPosition = await position(`Архины касс ${stamp}`);
    const monthlyPosition = await position(`Нярав ${stamp}`);
    const boss = await staff('Boss', monthlyPosition);
    bossId = boss.id;
    bossToken = (await login(app, boss)).accessToken;
    dorj = await staff('Dorj', liquorPosition);
    enkh = await staff('Enkh', liquorPosition);
    monthly = await staff('Month', monthlyPosition);
    // Another suite of this worker may have set the day the results count from.
    await http().put(api('/kpi-settings')).set(bearer(admin)).send({ kpiFrom: null }).expect(200);
    const saved = (
      await http()
        .put(api(`/positions/${liquorPosition}`))
        .set(bearer(admin))
        .send({
          baseSalary: '1000000',
          monthlyRun: false,
          items: [
            ['Төлөвлөгөө', 'SALES_PLAN', 'AUTO', null, 'MONTHLY', '300000'],
            ['Үүрэг', 'MANUAL', 'USER', bossId, 'WEEKLY', '200000'],
          ].map(([name, source, evaluatorKind, evaluatorUserId, frequency, amount]) => ({
            name,
            source,
            amount,
            thresholdPercent: '0',
            evaluatorKind,
            evaluatorUserId,
            frequency,
          })),
        })
        .expect(200)
    ).body as { items: { key: string }[] };
    [planItem, orderItem] = saved.items.map((item) => item.key) as [string, string];
    await db.execute(
      sql`INSERT INTO payroll_salaries (user_id, effective_month, base_salary, kpi_amount)
          VALUES (${dorj.id}, ${MONTH}, 1000000, 500000), (${monthly.id}, ${MONTH}, 1000000, 0)`,
    );
    await http()
      .put('/api/v1/store-kpi/sales-plans/places')
      .query({ month: MONTH })
      .set(bearer(admin))
      .send({
        places: [{ tillId: hall.till.id, mode: 'PERSON', positionIds: [liquorPosition] }],
      })
      .expect(200);
    await http()
      .put('/api/v1/store-kpi/sales-plans')
      .set(bearer(admin))
      .send({
        month: MONTH,
        tillId: hall.till.id,
        userId: dorj.id,
        from: '2025-08-01',
        to: '2025-08-31',
        amount: '3100000',
        status: 'APPROVED',
      })
      .expect(200);
    // Ten days ask for 1,000,000 of the month's 3,100,000.
    await sold(dorj.id, '2025-08-04', '600000');
    await sold(dorj.id, '2025-08-13', '400000');
    await sold(enkh.id, '2025-08-14', '900000');
  });
  afterAll(async () => {
    await app.close();
  });

  it('opens a turn only for someone paid by the turn, for days that have come', async () => {
    const viewer = await customRoleUser(app, admin, ['hr.payroll.view']);
    const days = { from: '2025-08-04', to: '2025-08-13' };
    await open(days, 403, viewer);
    await open({ ...days, userId: monthly.id }, 422);
    await open({ ...days, userId: 999999999 }, 422);
    // No salary is set for the second cashier yet.
    await open({ ...days, userId: enkh.id }, 422);
    await open({ from: '2025-08-13', to: '2025-08-04' }, 422);
    await open({ from: '2025-06-01', to: '2025-08-13' }, 422);
    await open({ from: '2025-08-04', to: '2125-08-13' }, 422);

    first = (await open(days)).body as RunJson;
    expect(first).toMatchObject({
      kind: 'TURN',
      month: MONTH,
      status: 'DRAFT',
      turn: { userId: dorj.id, from: days.from, to: days.to, days: 10 },
      handoverCounts: [],
    });
    // The days are taken: the same person's other turn may not touch them.
    await open({ from: '2025-08-13', to: '2025-08-20' }, 409);
    // The month's runs do not list it, the turns do.
    const listed = async (path: string) =>
      ((await http().get(api(path)).set(bearer(viewer)).expect(200)).body as RunJson[]).map(
        (run) => run.id,
      );
    expect(await listed('/runs')).not.toContain(first.id);
    expect(await listed('/turns')).toContain(first.id);
  });

  it('pays the whole salary and judges the plan by the turn’s share of it', async () => {
    const line = lineOf(first);
    expect(line).toMatchObject({
      kind: 'TURN',
      turnFrom: '2025-08-04',
      turnTo: '2025-08-13',
      baseSalary: '1000000.00',
      unscoredCount: 1,
    });
    expect(itemOf(first, planItem)).toMatchObject({
      scorePercent: '100',
      earned: '300000.00',
      basis: {
        from: '2025-08-04',
        to: '2025-08-13',
        plan: { amount: '1000000.00', actual: '1000000.00', met: true, own: true },
      },
    });
    // The two Saturdays of the turn are rated by the evaluator; the week after it is not its own.
    expect(itemOf(first, orderItem).scorePercent).toBeNull();
    await punch(dorj.id, '2025-08-08');
    await rate('2025-08-09', 'FAIR');
    await rate('2025-08-16', 'POOR');
    first = await getRun(first.id);
    expect(itemOf(first, orderItem)).toMatchObject({ scorePercent: '50', earned: '100000.00' });
    expect(lineOf(first)).toMatchObject({ kpiTotal: '400000.00', gross: '1400000.00' });
  });

  it('takes the advances and the stocktake shortage due by the day it is paid', async () => {
    const before = lineOf(await getRun(first.id));
    const kept = await advance('100000');
    const wrong = await advance('70000');
    expect(lineOf(await getRun(first.id)).advance).toBe('170000.00');
    await http()
      .post(api(`/advances/${wrong}/void`))
      .set(bearer(admin))
      .send({ reason: 'Буруу' })
      .expect(200);
    // The count was approved in a later month, whose name its shortage carries.
    await shortage('turns:count:1', '40000', businessDate().slice(0, 7));
    const line = lineOf(await getRun(first.id));
    expect(line).toMatchObject({ advance: '100000.00', deductionsCount: '40000.00' });
    expect(Number(before.net) - Number(line.net)).toBe(140000);
    expect(kept).toBeGreaterThan(0);
    const waiting = (
      await http()
        .get(api('/source-deductions'))
        .query({ userId: dorj.id })
        .set(bearer(admin))
        .expect(200)
    ).body as { state: string }[];
    expect(waiting.map((row) => row.state)).toEqual(['WAITING_TURN']);
  });

  it('waits for the handover stocktake before it is approved', async () => {
    const asApp = await connectAs('app');
    try {
      const count = async (day: string, status: string): Promise<number> =>
        Number.parseInt(
          (
            await asApp.query<{ id: string }>(
              `INSERT INTO stocktakes (warehouse_id, kind, status, scope_mode, started_at, created_by)
               VALUES ($1, 'PRODUCT', $2, 'ALL', $3, $4) RETURNING id`,
              [hall.store.id, status, `${day}T07:30:00+08:00`, bossId],
            )
          ).rows[0]!.id,
          10,
        );
      await count('2025-08-10', 'COUNTING');
      await count('2025-08-14', 'CANCELLED');
      const handover = await count('2025-08-14', 'REVIEW');
      expect((await getRun(first.id)).handoverCounts).toMatchObject([
        { id: handover, day: '2025-08-14', finished: false },
      ]);
      const refused = await act(first.id, 'submit', 409);
      expect(refused.body).toMatchObject({
        code: 'DOC_STATE_INVALID',
        params: { openCounts: 1 },
      });
      await act(first.id, 'approve', 409);
      await db.execute(sql`UPDATE stocktakes SET status = 'CANCELLED' WHERE id = ${handover}`);
      expect((await getRun(first.id)).handoverCounts).toEqual([]);
    } finally {
      await asApp.end();
    }
  });

  it('pays the person once: the payslip, the advance and the days are closed', async () => {
    await act(first.id, 'submit');
    first = (await act(first.id, 'approve')).body as RunJson;
    expect(first.status).toBe('APPROVED');
    const { accessToken } = await login(app, dorj);
    const mine = (await http().get(api('/me/payslips')).set(bearer(accessToken)).expect(200))
      .body as LineJson[];
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ kind: 'TURN', turnTo: '2025-08-13', advance: '100000.00' });
    expect(mine[0]?.net).toBe(lineOf(first).net);
    // An older app asks by the month.
    await http()
      .get(api(`/me/payslips/${MONTH}`))
      .set(bearer(accessToken))
      .expect(200);
    const other = (await login(app, enkh)).accessToken;
    await http()
      .get(api(`/me/payslips/${MONTH}`))
      .set(bearer(other))
      .expect(404);

    const [settled] = (
      await http().get(api('/advances')).query({ userId: dorj.id }).set(bearer(admin)).expect(200)
    ).body as { id: number }[];
    await http()
      .post(api(`/advances/${settled!.id}/void`))
      .set(bearer(admin))
      .send({ reason: 'Буруу' })
      .expect(409);
    // A rating inside the paid turn is closed, one after it is not.
    await rate('2025-08-09', 'GOOD', 409);
    await rate('2025-08-16', 'GOOD');
    await http()
      .delete(api(`/turns/${first.id}`))
      .set(bearer(admin))
      .expect(409);
    await http()
      .put(api(`/turns/${first.id}`))
      .set(bearer(admin))
      .send({ from: '2025-08-04', to: '2025-08-12' })
      .expect(409);
  });

  it('counts the month’s tax credit and insurance once over the turns that end in it', async () => {
    const paid = lineOf(first);
    let second = (await open({ from: '2025-08-20', to: '2025-08-25' })).body as RunJson;
    // Six days ask for 600,000 and nothing was sold.
    expect(itemOf(second, planItem)).toMatchObject({ scorePercent: '0', earned: '0.00' });
    expect(lineOf(second)).toMatchObject({ advance: '0.00', deductionsCount: '0.00' });
    await score(second, orderItem, '100');
    second = await getRun(second.id);
    const line = lineOf(second);
    expect(line.gross).toBe('1200000.00');
    const settings = (await http().get(api('/settings')).set(bearer(admin)).expect(200)).body as {
      employeeSiPercent: string;
      pitPercent: string;
      pitCredits: { upTo: string | null; credit: string }[];
    };
    const gross = Number(paid.gross) + Number(line.gross);
    const insurance = (gross * Number(settings.employeeSiPercent)) / 100;
    const taxable = gross - insurance;
    const credit = Number(
      settings.pitCredits.find((step) => step.upTo === null || taxable <= Number(step.upTo))
        ?.credit ?? '0',
    );
    expect(Number(paid.employeeSi) + Number(line.employeeSi)).toBeCloseTo(insurance, 2);
    expect(Number(paid.pit) + Number(line.pit)).toBeCloseTo(
      (taxable * Number(settings.pitPercent)) / 100 - credit,
      2,
    );
    await act(second.id, 'submit');
    await act(second.id, 'approve');

    // The month's own run leaves the person out, and its insurance list holds both turns in one row.
    const run = (
      await http()
        .post(api('/runs'))
        .set(bearer(admin))
        .set(idempotency())
        .send({ month: MONTH })
        .expect(201)
    ).body as RunJson;
    expect(run).toMatchObject({ kind: 'MONTH', turn: null });
    const people = run.lines.map((row) => row.userId);
    expect(people).toContain(monthly.id);
    expect(people).not.toContain(dorj.id);
    await act(run.id, 'submit');
    await act(run.id, 'approve');
    const file = await http()
      .get(api(`/runs/${run.id}/social-insurance.xlsx`))
      .set(bearer(admin))
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(file.body as ArrayBuffer);
    const rows: unknown[][] = [];
    workbook.worksheets[0]?.eachRow((row) => rows.push((row.values as unknown[]).slice(1)));
    const own = rows.filter((row) => row[1] === first.turn!.fullName);
    expect(own).toHaveLength(1);
    expect(own[0]![4]).toBe(gross);

    // The approved month closes nothing for someone paid by the turn.
    await advance('10000');
    const { accessToken } = await login(app, dorj);
    const kpi = (
      await http().get(api('/me/kpi')).query({ month: MONTH }).set(bearer(accessToken)).expect(200)
    ).body as { approved: boolean; items: unknown[] };
    expect(kpi).toMatchObject({ approved: false });
    expect(kpi.items).toHaveLength(2);
  });

  it('is reopened with a reason, keeps its row, and changes its days', async () => {
    await act(first.id, 'reopen', 200, { reason: 'Өдөр буруу' });
    await http()
      .delete(api(`/turns/${first.id}`))
      .set(bearer(admin))
      .expect(409);
    const change = (body: Record<string, unknown>, expected = 200) =>
      http()
        .put(api(`/turns/${first.id}`))
        .set(bearer(admin))
        .send(body)
        .expect(expected);
    await change({ from: '2025-08-04', to: '2025-08-20' }, 409);
    const moved = (await change({ from: '2025-08-04', to: '2025-08-12' })).body as RunJson;
    expect(moved.turn).toMatchObject({ to: '2025-08-12', days: 9 });
    // Nine days ask for 900,000 and brought 600,000.
    expect(itemOf(moved, planItem)).toMatchObject({ scorePercent: '0' });
    // Both advances are open again: the first turn's own, and the one typed since.
    expect(lineOf(moved)).toMatchObject({ advance: '110000.00', deductionsCount: '40000.00' });
  });

  it('takes a shortage larger than the pay over the turns that follow', async () => {
    const debtor = await staff('Debt', liquorPosition);
    // The month's own run is approved by now, so the salary is in force from the month before.
    await db.execute(
      sql`INSERT INTO payroll_salaries (user_id, effective_month, base_salary, kpi_amount)
          VALUES (${debtor.id}, '2025-07', 1000000, 500000)`,
    );
    const turn = async (from: string, to: string): Promise<RunJson> => {
      const run = (await open({ userId: debtor.id, from, to })).body as RunJson;
      await score(run, planItem, '100');
      await score(run, orderItem, '100');
      return getRun(run.id);
    };
    const settle = async (run: RunJson): Promise<RunJson> => {
      await act(run.id, 'submit');
      return (await act(run.id, 'approve')).body as RunJson;
    };
    let one = await turn('2025-08-05', '2025-08-06');
    const room = Number(lineOf(one).net);
    expect(room).toBeGreaterThan(0);
    // Six times what the turn pays, charged by shares when the handover count is posted.
    await shortage('turns:count:9:shares', '7000000', MONTH, debtor.id);
    const left = 7000000 - room;
    one = await getRun(one.id);
    expect(Number(lineOf(one).deductionsCount)).toBeCloseTo(room, 2);
    expect(Number(lineOf(one).carried)).toBeCloseTo(left, 2);
    expect(lineOf(one).net).toBe('0.00');
    one = await settle(one);

    // The next turn of the same month takes what is left, up to its own pay.
    let two = await turn('2025-08-20', '2025-08-21');
    const second = Number(lineOf(two).deductionsCount);
    expect(second).toBeGreaterThan(0);
    expect(lineOf(two).net).toBe('0.00');
    expect(Number(lineOf(two).carried)).toBeCloseTo(left - second, 2);
    two = await settle(two);
    // What the later turn took holds the earlier one closed.
    await act(one.id, 'reopen', 409, { reason: 'Буцаах' });
    await act(two.id, 'reopen', 200, { reason: 'Буцаах' });
    await act(one.id, 'reopen', 200, { reason: 'Буцаах' });
    expect(Number(lineOf(await getRun(one.id)).carried)).toBeCloseTo(left, 2);
  });

  it('suggests the turns the punches show, and lets a draft opened by mistake go', async () => {
    const today = businessDate();
    const ago = (days: number): string => {
      const at = new Date(`${today}T12:00:00Z`);
      at.setUTCDate(at.getUTCDate() - days);
      return at.toISOString().slice(0, 10);
    };
    for (const days of [30, 29, 27, 10, 9]) await punch(dorj.id, ago(days));
    const personOf = async () => {
      const people = (await http().get(api('/turns/people')).set(bearer(admin)).expect(200))
        .body as {
        userId: number;
        hasTerms: boolean;
        paidTo: string | null;
        unpaid: { from: string; to: string; workedDays: number; running: boolean }[];
      }[];
      expect(people.map((row) => row.userId)).not.toContain(monthly.id);
      expect(people.find((row) => row.userId === enkh.id)).toMatchObject({ hasTerms: false });
      return people.find((row) => row.userId === dorj.id)!;
    };
    expect(await personOf()).toMatchObject({
      hasTerms: true,
      paidTo: '2025-08-25',
      unpaid: [
        { from: ago(30), to: ago(27), workedDays: 3, running: false },
        { from: ago(10), to: ago(9), workedDays: 2, running: false },
      ],
    });
    const draft = (await open({ from: ago(30), to: ago(27) })).body as RunJson;
    expect((await personOf()).unpaid).toMatchObject([{ from: ago(10) }]);
    // No plan was typed for those days: the item waits for a person.
    expect(itemOf(draft, planItem).scorePercent).toBeNull();
    await http()
      .delete(api(`/turns/${draft.id}`))
      .set(bearer(admin))
      .expect(204);
    await http()
      .get(api(`/runs/${draft.id}`))
      .set(bearer(admin))
      .expect(404);
    const asApp = await connectAs('app');
    try {
      expect(
        await sqlStateOf(asApp.query(`DELETE FROM payroll_runs WHERE id = $1`, [first.id])),
      ).toBe('23514');
      expect(
        await sqlStateOf(
          asApp.query(
            `INSERT INTO payroll_runs (kind, month, turn_user_id, turn_from, turn_to, settings, created_by)
             SELECT 'TURN', month, turn_user_id, turn_from, turn_to, settings, created_by
               FROM payroll_runs WHERE id = $1`,
            [first.id],
          ),
        ),
      ).toBe('23P01');
    } finally {
      await asApp.end();
    }
  });
});
