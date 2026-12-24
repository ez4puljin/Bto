import type { NestExpressApplication } from '@nestjs/platform-express';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { connectAs, createHttpApp, sqlStateOf } from '../harness/apps';
import { idempotency } from '../harness/catalog';
import { bearer, customRoleUser, login, seedUser, type SeededUser } from '../harness/identity';

interface ItemJson {
  id: number;
  key: string;
  name: string;
  source: 'ATTENDANCE' | 'MANUAL';
  amount: string;
  scorePercent: string | null;
  basePercent: string | null;
  penaltyPercent: string | null;
  earned: string;
  note: string | null;
}
interface LineJson {
  id: number;
  runId: number;
  userId: number;
  fullName: string;
  baseSalary: string;
  monthlySalary: string;
  salaryDays: number | null;
  salaryMonthDays: number | null;
  paysSocialInsurance: boolean;
  workdays: number | null;
  attendedDays: number | null;
  lateDays: number | null;
  items: ItemJson[];
  adjustments: { id: number; kind: string; amount: string }[];
  advances: { id: number; amount: string }[];
  gross: string;
  siBase: string;
  employeeSi: string;
  employerSi?: string;
  pitCredit: string;
  totalCost?: string;
  pit: string;
  advance: string;
  deductions: string;
  net: string;
}
interface RunJson {
  id: number;
  month: string;
  status: 'DRAFT' | 'APPROVED';
  lineCount: number;
  unscoredCount: number;
  reopenReason: string | null;
  totals: { net: string; employerSi: string };
  lines: LineJson[];
}
interface TermsJson {
  userId: number;
  hasTerms: boolean;
  baseSalary: string;
  kpiAmount: string;
  monthlyTotal: string;
  paysSocialInsurance: boolean;
  bankName: string | null;
  bankAccount: string | null;
  bankHolder: string | null;
}

/**
 * Payroll (ADR-0235, ADR-0359): the rates, each employee's salary (base + KPI amount) with their
 * insurance and bank account, a run built with the time report shown beside one KPI line scored
 * 100 % until a manager who sees no amount sets it, an advance deducted, an uninsured employee,
 * recompute, approval freezing the lines in the database too, reopening with a reason, and an
 * employee reading only their own approved payslip; a newcomer's base salary split by the workdays
 * of the employed span while the KPI stays whole, frozen at approval. Months before today's are
 * seeded straight into the salary history, as the API only sets this or the next payroll month.
 * Synthetic data; September and October 2026 have 22 Mon–Fri days each.
 */
describe('payroll', () => {
  let app: NestExpressApplication;
  let admin: string;
  let hr: string;
  let office: string;
  let manager: string;
  let accountant: string;
  let insured: SeededUser;
  let uninsured: SeededUser;
  let insuredToken: string;
  let uninsuredToken: string;
  let run: RunJson;
  let advanceId: number;
  const http = () => request(app.getHttpServer());
  const MONTH = '2026-10';
  const api = (path: string) => `/api/v1/payroll${path}`;
  const lineOf = (body: RunJson, user: SeededUser): LineJson => {
    const line = body.lines.find((entry) => entry.userId === user.id);
    if (!line) throw new Error(`no line for user ${user.id}`);
    return line;
  };
  const kpiOf = (line: LineJson): ItemJson => {
    const item = line.items.find((entry) => entry.key === 'kpi');
    if (!item) throw new Error('no KPI item');
    expect(line.items).toHaveLength(1);
    return item;
  };
  /** A salary for a month before today's, as the migration carried history over (ADR-0359). */
  const seedSalary = async (userId: number, month: string, base: string, kpi: string) => {
    const asApp = await connectAs('app');
    try {
      await asApp.query(
        `INSERT INTO payroll_salaries (user_id, effective_month, base_salary, kpi_amount, updated_by)
         VALUES ($1, $2, $3, $4, $1)
         ON CONFLICT (user_id, effective_month)
         DO UPDATE SET base_salary = EXCLUDED.base_salary, kpi_amount = EXCLUDED.kpi_amount`,
        [userId, month, base, kpi],
      );
    } finally {
      await asApp.end();
    }
  };
  const getRun = async (): Promise<RunJson> =>
    (
      await http()
        .get(api(`/runs/${run.id}`))
        .set(bearer(hr))
        .expect(200)
    ).body as RunJson;
  const punchIn = (userId: number, day: number, time: string, month = MONTH) =>
    http()
      .post('/api/v1/hr/attendance/events')
      .set(bearer(hr))
      .send({
        userId,
        kind: 'IN',
        at: new Date(`${month}-${String(day).padStart(2, '0')}T${time}:00+08:00`).toISOString(),
        note: 'Тест',
      })
      .expect(201);

  beforeAll(async () => {
    app = await createHttpApp();
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    hr = (await login(app, await seedUser(app, { roles: ['HR'] }))).accessToken;
    office = (await login(app, await seedUser(app, { roles: ['OFFICE'] }))).accessToken;
    manager = await customRoleUser(app, admin, ['hr.payroll.score']);
    accountant = (await login(app, await seedUser(app, { roles: ['ACCOUNTANT'] }))).accessToken;
    insured = await seedUser(app);
    uninsured = await seedUser(app);
    insuredToken = (await login(app, insured)).accessToken;
    uninsuredToken = (await login(app, uninsured)).accessToken;
  });
  afterAll(async () => {
    await app.close();
  });

  it('keeps the rates in settings, with the rights', async () => {
    const settings = (await http().get(api('/settings')).set(bearer(hr)).expect(200)).body as {
      latePenaltyPercent: string;
      employeeSiPercent: string;
      pitCredits: unknown[];
    };
    expect(settings).toMatchObject({ latePenaltyPercent: '2', employeeSiPercent: '11.5' });
    expect(settings.pitCredits).toHaveLength(7);
    for (const token of [office, insuredToken, manager]) {
      await http().get(api('/settings')).set(bearer(token)).expect(403);
      await http().get(api('/runs')).set(bearer(token)).expect(403);
      await http().get(api('/terms')).set(bearer(token)).expect(403);
      await http().get(api('/advances')).set(bearer(token)).expect(403);
      await http().put(api('/settings')).set(bearer(token)).send(settings).expect(403);
    }
    await http()
      .put(api('/settings'))
      .set(bearer(hr))
      .send({ ...settings, employeeSiPercent: '101' })
      .expect(422);
    const saved = await http().put(api('/settings')).set(bearer(hr)).send(settings).expect(200);
    expect(saved.body).toMatchObject({ latePenaltyPercent: '2', minimumWage: '792000' });
  });

  it('keeps each employee’s insurance and bank account, readable only by payroll and themselves', async () => {
    const banks = await http().get(api('/banks')).set(bearer(hr)).expect(200);
    expect((banks.body as { banks: string[] }).banks).toContain('Хаан банк');
    await http().get(api('/banks')).set(bearer(office)).expect(403);
    const saved = await http()
      .put(api(`/terms/${insured.id}`))
      .set(bearer(hr))
      .send({
        paysSocialInsurance: true,
        active: true,
        bankName: 'Хаан банк',
        bankAccount: '5012 3456-78',
        bankHolder: null,
      })
      .expect(200);
    expect(saved.body).toMatchObject({
      bankName: 'Хаан банк',
      bankAccount: '5012345678',
      hasTerms: false,
    });
    await http()
      .put(api(`/terms/${uninsured.id}`))
      .set(bearer(hr))
      .send({ paysSocialInsurance: false, active: true })
      .expect(200);
    for (const bad of [
      { bankName: 'Хаан банк', bankAccount: '12-34' },
      { bankName: 'Хаан банк', bankAccount: null },
      { bankName: null, bankAccount: '5012345678' },
      { bankName: 'Байхгүй банк', bankAccount: '5012345678' },
    ]) {
      await http()
        .put(api(`/terms/${uninsured.id}`))
        .set(bearer(hr))
        .send({ paysSocialInsurance: false, active: true, ...bad })
        .expect(422);
    }
    await http()
      .put(api(`/terms/${uninsured.id}`))
      .set(bearer(office))
      .send({ paysSocialInsurance: false, active: true })
      .expect(403);
    await http()
      .put(api(`/terms/${uninsured.id}/salary`))
      .set(bearer(manager))
      .send({ baseSalary: '1', kpiAmount: '0', effective: 'NEXT_MONTH' })
      .expect(403);
    await http()
      .put(api(`/terms/${uninsured.id}/salary`))
      .set(bearer(hr))
      .send({ baseSalary: '-5', kpiAmount: '0', effective: 'NEXT_MONTH' })
      .expect(422);

    // The history the migration carried over: base + KPI from September and October.
    await seedSalary(insured.id, '2026-09', '1000000', '500000');
    await seedSalary(uninsured.id, '2026-10', '800000', '150000');
    const terms = (await http().get(api('/terms')).set(bearer(hr)).expect(200)).body as TermsJson[];
    expect(terms.find((row) => row.userId === insured.id)).toMatchObject({
      hasTerms: true,
      baseSalary: '1000000.00',
      kpiAmount: '500000.00',
      monthlyTotal: '1500000.00',
    });

    // Everybody reads their own sheet and account, and only their own.
    const mine = await http().get(api('/me/terms')).set(bearer(insuredToken)).expect(200);
    expect(mine.body).toMatchObject({
      hasTerms: true,
      baseSalary: '1000000.00',
      kpiAmount: '500000.00',
      bankAccount: '5012345678',
    });
    const none = await http().get(api('/me/terms')).set(bearer(office)).expect(200);
    expect(none.body).toMatchObject({ hasTerms: false, items: [], bankAccount: null });
    await http()
      .get(api(`/terms/${uninsured.id}`))
      .set(bearer(insuredToken))
      .expect(403);
    // The audit keeps the last four digits only.
    const asApp = await connectAs('app');
    try {
      const audit = await asApp.query<{ after: unknown }>(
        `SELECT after FROM audit_log WHERE entity = 'payroll_terms' AND entity_id = $1`,
        [String(insured.id)],
      );
      expect(audit.rowCount).toBeGreaterThan(0);
      expect(JSON.stringify(audit.rows)).not.toContain('5012345678');
    } finally {
      await asApp.end();
    }
  });

  it('builds the month from attendance and deducts the advance', async () => {
    // Monday to Friday, 09:00 with ten minutes of grace: October 2026 plans 22 days.
    await http()
      .put(`/api/v1/hr/employees/${insured.id}`)
      .set(bearer(hr))
      .send({
        tracked: true,
        workStart: '09:00',
        workEnd: '18:00',
        graceMinutes: 10,
        workdays: '1111100',
        siteIds: [],
      })
      .expect(200);
    const weekdays = Array.from({ length: 31 }, (_, index) => index + 1).filter(
      (day) => new Date(Date.UTC(2026, 9, day)).getUTCDay() % 6 !== 0,
    );
    expect(weekdays).toHaveLength(22);
    // Absent on the last two workdays, late on the first two.
    for (const [index, day] of weekdays.slice(0, 20).entries()) {
      await punchIn(insured.id, day, index < 2 ? '09:30' : '08:55');
    }
    const advance = await http()
      .post(api('/advances'))
      .set(bearer(hr))
      .set(idempotency())
      .send({
        userId: insured.id,
        month: MONTH,
        amount: '300000',
        paidOn: '2026-10-15',
        note: 'Урьдчилгаа',
      })
      .expect(201);
    advanceId = (advance.body as { id: number }).id;
    await http()
      .post(api('/advances'))
      .set(bearer(manager))
      .set(idempotency())
      .send({ userId: insured.id, month: MONTH, amount: '1', paidOn: '2026-10-15' })
      .expect(403);

    await http()
      .post(api('/runs'))
      .set(bearer(hr))
      .set(idempotency())
      .send({ month: '2999-01' })
      .expect(422);
    await http()
      .post(api('/runs'))
      .set(bearer(manager))
      .set(idempotency())
      .send({ month: MONTH })
      .expect(403);
    const created = await http()
      .post(api('/runs'))
      .set(bearer(hr))
      .set(idempotency())
      .send({ month: MONTH })
      .expect(201);
    run = created.body as RunJson;
    // The KPI is scored 100 % until a manager says otherwise (ADR-0359 #4).
    expect(run).toMatchObject({ month: MONTH, status: 'DRAFT', lineCount: 2, unscoredCount: 0 });
    await http()
      .post(api('/runs'))
      .set(bearer(hr))
      .set(idempotency())
      .send({ month: MONTH })
      .expect(409);

    const line = lineOf(run, insured);
    expect(line).toMatchObject({
      workdays: 22,
      attendedDays: 20,
      lateDays: 2,
      advance: '300000.00',
      // Employed the whole month: the salary whole.
      baseSalary: '1000000.00',
      monthlySalary: '1000000.00',
      salaryDays: 22,
      salaryMonthDays: 22,
    });
    // One KPI line of 500,000 at 100 %; the attendance is shown beside it, not scored by it.
    expect(kpiOf(line)).toMatchObject({
      source: 'MANUAL',
      amount: '500000.00',
      scorePercent: '100',
      earned: '500000.00',
    });
    expect(line.gross).toBe('1500000.00');
  });

  it('lets a manager score the work items without seeing any pay', async () => {
    const runs = await http().get(api('/scoring/runs')).set(bearer(manager)).expect(200);
    expect(runs.body).toEqual([
      { runId: run.id, month: MONTH, status: 'DRAFT', manualCount: 2, unscoredCount: 0 },
    ]);
    const sheet = await http()
      .get(api(`/scoring/runs/${run.id}`))
      .set(bearer(manager))
      .expect(200);
    const text = JSON.stringify(sheet.body);
    for (const secret of ['amount', 'earned', 'gross', 'net', 'baseSalary', '500000', '1000000']) {
      expect(text).not.toContain(secret);
    }
    // The month's attendance stands beside the KPI percent: days, never money (ADR-0359 #4).
    const sheetLines = (sheet.body as { lines: Record<string, unknown>[] }).lines;
    expect(sheetLines.every((entry) => 'attendanceMeasured' in entry && 'workdays' in entry)).toBe(
      true,
    );
    expect(
      sheetLines.flatMap((entry) => entry.items as { name: string }[]).map((i) => i.name),
    ).toEqual(['KPI', 'KPI']);
    await http()
      .get(api(`/runs/${run.id}`))
      .set(bearer(manager))
      .expect(403);
    await http()
      .get(api(`/scoring/runs/${run.id}`))
      .set(bearer(insuredToken))
      .expect(403);
    await http().get(api('/scoring/runs')).set(bearer(office)).expect(403);

    const work = kpiOf(lineOf(run, insured));
    const plan = kpiOf(lineOf(run, uninsured));
    await http()
      .put(api(`/scoring/runs/${run.id}/scores`))
      .set(bearer(insuredToken))
      .send({ scores: [{ itemId: work.id, scorePercent: '100' }] })
      .expect(403);
    // A percent above 100 is no percent.
    await http()
      .put(api(`/scoring/runs/${run.id}/scores`))
      .set(bearer(manager))
      .send({ scores: [{ itemId: work.id, scorePercent: '120' }] })
      .expect(422);
    const scored = await http()
      .put(api(`/scoring/runs/${run.id}/scores`))
      .set(bearer(manager))
      .send({
        scores: [
          { itemId: work.id, scorePercent: '50', note: 'Гомдол 2 удаа' },
          { itemId: plan.id, scorePercent: '100' },
        ],
      })
      .expect(200);
    expect(JSON.stringify(scored.body)).toContain('Гомдол 2 удаа');

    run = await getRun();
    expect(run.unscoredCount).toBe(0);
    const line = lineOf(run, insured);
    // 500,000 scored 50 % = 250,000; the base is paid whole: gross 1,000,000 + 250,000.
    expect(kpiOf(line)).toMatchObject({ scorePercent: '50', earned: '250000.00' });
    expect(line).toMatchObject({
      gross: '1250000.00',
      employeeSi: '143750.00',
      employerSi: '156250.00',
      pit: '94625.00',
      advance: '300000.00',
      net: '711625.00',
      totalCost: '1406250.00',
    });
    // No social insurance: no tax either, the whole gross is paid.
    expect(lineOf(run, uninsured)).toMatchObject({
      gross: '950000.00',
      employeeSi: '0.00',
      employerSi: '0.00',
      pit: '0.00',
      net: '950000.00',
    });
  });

  it('takes free lines and recomputes a draft', async () => {
    const other = lineOf(run, uninsured);
    const deducted = await http()
      .post(api(`/runs/${run.id}/lines/${other.id}/adjustments`))
      .set(bearer(hr))
      .set(idempotency())
      .send({ kind: 'DEDUCTION', name: 'Торгууль', amount: '10000' })
      .expect(201);
    expect(deducted.body).toMatchObject({ deductions: '10000.00', net: '940000.00' });
    const bonus = await http()
      .post(api(`/runs/${run.id}/lines/${other.id}/adjustments`))
      .set(bearer(hr))
      .set(idempotency())
      .send({ kind: 'ADDITION', name: 'Шагнал', amount: '50000', taxable: true })
      .expect(201);
    expect(bonus.body).toMatchObject({ gross: '1000000.00', net: '990000.00' });
    const bonusId = (bonus.body as LineJson).adjustments.find((row) => row.kind === 'ADDITION')?.id;
    const removed = await http()
      .delete(api(`/runs/${run.id}/lines/${other.id}/adjustments/${bonusId}`))
      .set(bearer(hr))
      .expect(200);
    expect(removed.body).toMatchObject({ gross: '950000.00', net: '940000.00' });
    await http()
      .post(api(`/runs/${run.id}/lines/${other.id}/adjustments`))
      .set(bearer(manager))
      .set(idempotency())
      .send({ kind: 'ADDITION', name: 'Шагнал', amount: '1' })
      .expect(403);

    // HR corrects a missed punch on the 29th; the run follows only when recomputed.
    await punchIn(insured.id, 29, '08:50');
    expect(lineOf(await getRun(), insured).attendedDays).toBe(20);
    // A changed October salary reaches the draft only on request, and the score stays with its item.
    await seedSalary(uninsured.id, MONTH, '900000', '200000');
    await http()
      .post(api(`/runs/${run.id}/recompute`))
      .set(bearer(manager))
      .send({})
      .expect(403);
    const again = await http()
      .post(api(`/runs/${run.id}/recompute`))
      .set(bearer(hr))
      .send({})
      .expect(200);
    const line = lineOf(again.body as RunJson, insured);
    expect(line).toMatchObject({ workdays: 22, attendedDays: 21, lateDays: 2 });
    expect(kpiOf(line)).toMatchObject({ scorePercent: '50', earned: '250000.00' });
    expect(lineOf(again.body as RunJson, uninsured).baseSalary).toBe('800000.00');
    const refreshed = await http()
      .post(api(`/runs/${run.id}/recompute`))
      .set(bearer(hr))
      .send({ refreshTerms: true })
      .expect(200);
    const fresh = lineOf(refreshed.body as RunJson, uninsured);
    expect(fresh).toMatchObject({
      baseSalary: '900000.00',
      gross: '1100000.00',
      net: '1090000.00',
    });
    expect(kpiOf(fresh)).toMatchObject({ scorePercent: '100', earned: '200000.00' });
    run = refreshed.body as RunJson;
  });

  it('shows nobody a payslip before approval, and freezes the run at approval', async () => {
    expect(
      (await http().get(api('/me/payslips')).set(bearer(insuredToken)).expect(200)).body,
    ).toEqual([]);
    await http()
      .get(api(`/me/payslips/${MONTH}`))
      .set(bearer(insuredToken))
      .expect(404);
    await http()
      .post(api(`/runs/${run.id}/approve`))
      .set(bearer(manager))
      .expect(403);
    // ADR-0359 #10: HR sends the month for review and the accountant approves it.
    await http()
      .post(api(`/runs/${run.id}/approve`))
      .set(bearer(hr))
      .expect(403);
    await http()
      .post(api(`/runs/${run.id}/submit`))
      .set(bearer(accountant))
      .expect(403);
    await http()
      .post(api(`/runs/${run.id}/approve`))
      .set(bearer(accountant))
      .expect(409);
    const submitted = await http()
      .post(api(`/runs/${run.id}/submit`))
      .set(bearer(hr))
      .expect(200);
    expect(submitted.body).toMatchObject({ status: 'REVIEW', submittedByName: expect.any(String) });
    await http()
      .post(api(`/runs/${run.id}/submit`))
      .set(bearer(hr))
      .expect(409);
    // An edit under review returns the month to HR's draft; it is sent again.
    const edited = await http()
      .post(api(`/runs/${run.id}/recompute`))
      .set(bearer(hr))
      .send({})
      .expect(200);
    expect(edited.body).toMatchObject({ status: 'DRAFT', submittedAt: null });
    await http()
      .post(api(`/runs/${run.id}/approve`))
      .set(bearer(accountant))
      .expect(409);
    await http()
      .post(api(`/runs/${run.id}/submit`))
      .set(bearer(hr))
      .expect(200);
    const approved = await http()
      .post(api(`/runs/${run.id}/approve`))
      .set(bearer(accountant))
      .expect(200);
    expect(approved.body).toMatchObject({ status: 'APPROVED', lineCount: 2 });
    const frozen = lineOf(approved.body as RunJson, insured);

    // Nothing moves an approved run: not a score, a recompute, a free line or an advance.
    const work = kpiOf(frozen);
    await http()
      .put(api(`/scoring/runs/${run.id}/scores`))
      .set(bearer(hr))
      .send({ scores: [{ itemId: work.id, scorePercent: '100' }] })
      .expect(409);
    await http()
      .post(api(`/runs/${run.id}/recompute`))
      .set(bearer(hr))
      .send({})
      .expect(409);
    await http()
      .post(api(`/runs/${run.id}/approve`))
      .set(bearer(accountant))
      .expect(409);
    await http()
      .post(api(`/runs/${run.id}/submit`))
      .set(bearer(hr))
      .expect(409);
    await http()
      .post(api(`/runs/${run.id}/lines/${frozen.id}/adjustments`))
      .set(bearer(hr))
      .set(idempotency())
      .send({ kind: 'DEDUCTION', name: 'Торгууль', amount: '1' })
      .expect(409);
    await http()
      .post(api('/advances'))
      .set(bearer(hr))
      .set(idempotency())
      .send({ userId: insured.id, month: MONTH, amount: '5000', paidOn: '2026-10-20' })
      .expect(409);
    await http()
      .post(api(`/advances/${advanceId}/void`))
      .set(bearer(hr))
      .send({ reason: 'Буруу' })
      .expect(409);
    // Changing the terms changes no payslip, and no salary goes into an approved month.
    await http()
      .put(api(`/terms/${insured.id}`))
      .set(bearer(hr))
      .send({ paysSocialInsurance: false, active: true, bankName: null, bankAccount: null })
      .expect(200);
    expect(await sqlStateOf(seedSalary(insured.id, MONTH, '5000000', '0'))).toBe('23514');
    expect(lineOf(await getRun(), insured)).toMatchObject({
      baseSalary: '1000000.00',
      net: frozen.net,
    });

    // The database says the same to the app role.
    const asApp = await connectAs('app');
    try {
      expect(
        await sqlStateOf(
          asApp.query('UPDATE payroll_lines SET net = 0 WHERE id = $1', [frozen.id]),
        ),
      ).toBe('23514');
      expect(
        await sqlStateOf(
          asApp.query('UPDATE payroll_line_items SET earned = 1 WHERE id = $1', [work.id]),
        ),
      ).toBe('23514');
      expect(
        await sqlStateOf(
          asApp.query('DELETE FROM payroll_line_items WHERE line_id = $1', [frozen.id]),
        ),
      ).toBe('23514');
      expect(
        await sqlStateOf(
          asApp.query(
            `INSERT INTO payroll_line_adjustments (line_id, kind, name, amount, created_by)
             VALUES ($1, 'DEDUCTION', 'x', 1, $2)`,
            [frozen.id, insured.id],
          ),
        ),
      ).toBe('23514');
      for (const table of [
        'payroll_advances',
        'payroll_terms',
        'payroll_settings',
        'payroll_salaries',
      ]) {
        expect(await sqlStateOf(asApp.query(`DELETE FROM ${table}`))).toBe('42501');
      }
      // A turn never approved may go (ADR-0402), a month's run never does.
      expect(await sqlStateOf(asApp.query('DELETE FROM payroll_runs'))).toBe('23514');
    } finally {
      await asApp.end();
    }
  });

  it('lets an employee read their own approved payslip and nobody else’s', async () => {
    const list = (await http().get(api('/me/payslips')).set(bearer(insuredToken)).expect(200))
      .body as LineJson[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ userId: insured.id, baseSalary: '1000000.00' });
    const slip = (
      await http()
        .get(api(`/me/payslips/${MONTH}`))
        .set(bearer(insuredToken))
        .expect(200)
    ).body as LineJson & { month: string };
    expect(slip).toMatchObject({ month: MONTH, workdays: 22, attendedDays: 21, lateDays: 2 });
    expect(slip.items.map((item) => item.earned)).toEqual(['250000.00']);
    expect(slip.advances).toEqual([
      expect.objectContaining({ amount: '300000.00', paidOn: '2026-10-15' }),
    ]);
    // The employer's cost is HR's side only.
    expect(slip.employerSi).toBeUndefined();
    expect(slip.totalCost).toBeUndefined();

    const theirs = (
      await http()
        .get(api(`/me/payslips/${MONTH}`))
        .set(bearer(uninsuredToken))
        .expect(200)
    ).body as LineJson;
    expect(theirs).toMatchObject({ userId: uninsured.id, net: '1090000.00' });
    // Another person's payslip is reached by no route an employee may call.
    const other = lineOf(run, uninsured);
    await http()
      .get(api(`/runs/${run.id}/lines/${other.id}`))
      .set(bearer(insuredToken))
      .expect(403);
    await http()
      .get(api(`/runs/${run.id}`))
      .set(bearer(insuredToken))
      .expect(403);
    await http()
      .get(api(`/runs/${run.id}/export.xlsx`))
      .set(bearer(insuredToken))
      .expect(403);
    await http().get(api('/advances')).set(bearer(insuredToken)).expect(403);
    // Someone on no run has no payslip; a month that is no month is refused.
    await http()
      .get(api(`/me/payslips/${MONTH}`))
      .set(bearer(office))
      .expect(404);
    await http().get(api('/me/payslips/2026-13')).set(bearer(insuredToken)).expect(422);

    const sheet = await http()
      .get(api(`/runs/${run.id}/export.xlsx`))
      .set(bearer(hr))
      .expect(200);
    expect(sheet.headers['content-type']).toContain('spreadsheetml');
    await http()
      .get(api(`/runs/${run.id}/export.xlsx`))
      .set(bearer(office))
      .expect(403);
  });

  it('gives the approved month’s insurance, tax and bank transfer lists (ADR-0359 #11)', async () => {
    const sheetOf = async (path: string): Promise<unknown[][]> => {
      const file = await http()
        .get(api(`/runs/${run.id}/${path}`))
        .set(bearer(accountant))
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
      workbook.worksheets[0]?.eachRow({ includeEmpty: true }, (row) =>
        rows.push((row.values as unknown[]).slice(1)),
      );
      return rows;
    };
    // The register number goes with the account: two Cyrillic letters and eight digits.
    await http()
      .put(api(`/terms/${insured.id}`))
      .set(bearer(hr))
      .send({
        paysSocialInsurance: false,
        active: true,
        bankName: 'Хаан банк',
        bankAccount: '5012345678',
        registerNo: 'AB12345678',
      })
      .expect(422);
    const saved = await http()
      .put(api(`/terms/${insured.id}`))
      .set(bearer(hr))
      .send({
        paysSocialInsurance: false,
        active: true,
        bankName: 'Хаан банк',
        bankAccount: '5012345678',
        registerNo: 'уб 12345678',
      })
      .expect(200);
    expect(saved.body).toMatchObject({ registerNo: 'УБ12345678' });
    // Leaving it out keeps it.
    const kept = await http()
      .put(api(`/terms/${insured.id}`))
      .set(bearer(hr))
      .send({
        paysSocialInsurance: false,
        active: true,
        bankName: 'Хаан банк',
        bankAccount: '5012345678',
      })
      .expect(200);
    expect(kept.body).toMatchObject({ registerNo: 'УБ12345678' });

    const approved = await getRun();
    const mine = lineOf(approved, insured);
    const theirs = lineOf(approved, uninsured);
    const money = (value: string) => Number(value);

    // Social insurance: the insured employee only, with both shares and a total.
    const si = await sheetOf('social-insurance.xlsx');
    expect(si[0]).toEqual([
      '№',
      'Ажилтан',
      'Регистрийн дугаар',
      'Албан тушаал',
      'НДШ ногдуулах цалин',
      'НДШ (ажилтан)',
      'НДШ (ажил олгогч)',
      'НДШ нийт',
    ]);
    expect(si).toHaveLength(3);
    expect(si[1]?.slice(0, 3)).toEqual([1, mine.fullName, 'УБ12345678']);
    expect(si[1]?.slice(4)).toEqual([
      money(mine.siBase),
      money(mine.employeeSi),
      money(String(mine.employerSi)),
      money(mine.employeeSi) + money(String(mine.employerSi)),
    ]);
    expect(si[2]?.[1]).toBe('Нийт');

    // Income tax: the taxed employee with the credit and the tax.
    const pit = await sheetOf('pit.xlsx');
    expect(pit).toHaveLength(3);
    expect(pit[1]?.slice(0, 4)).toEqual([1, mine.fullName, 'УБ12345678', money(mine.gross)]);
    expect(pit[1]?.slice(-2)).toEqual([money(mine.pitCredit), money(mine.pit)]);

    // The bank list: the paid account first with its total, the person without one apart.
    const bank = await sheetOf('bank-transfer.xlsx');
    expect(bank[0]).toEqual([
      '№',
      'Ажилтан',
      'Регистрийн дугаар',
      'Банк',
      'Дансны дугаар',
      'Данс эзэмшигч',
      'Шилжүүлэх дүн',
      'Гүйлгээний утга',
    ]);
    expect(bank[1]).toEqual([
      1,
      mine.fullName,
      'УБ12345678',
      'Хаан банк',
      '5012345678',
      mine.fullName,
      money(mine.net),
      `${MONTH} сарын цалин`,
    ]);
    expect(bank[2]?.[1]).toBe('Нийт');
    expect(bank[2]?.[6]).toBe(money(mine.net));
    expect(bank[4]?.[1]).toBe('Данс бүртгэлгүй ажилтан');
    expect(bank[5]?.slice(0, 2)).toEqual([1, theirs.fullName]);
    expect(bank[5]?.[6]).toBe(money(theirs.net));

    // Payroll's own people only.
    for (const path of ['social-insurance.xlsx', 'pit.xlsx', 'bank-transfer.xlsx']) {
      await http()
        .get(api(`/runs/${run.id}/${path}`))
        .set(bearer(office))
        .expect(403);
      await http()
        .get(api(`/runs/${run.id}/${path}`))
        .set(bearer(insuredToken))
        .expect(403);
    }
    // The register number stays out of the audit too.
    const asApp = await connectAs('app');
    try {
      const audit = await asApp.query<{ after: unknown }>(
        `SELECT after FROM audit_log WHERE entity = 'payroll_terms' AND entity_id = $1`,
        [String(insured.id)],
      );
      expect(JSON.stringify(audit.rows)).not.toContain('УБ12345678');
    } finally {
      await asApp.end();
    }
    await http()
      .put(api(`/terms/${insured.id}`))
      .set(bearer(hr))
      .send({
        paysSocialInsurance: false,
        active: true,
        bankName: null,
        bankAccount: null,
        registerNo: null,
      })
      .expect(200);
  });

  it('reopens with a reason, audited, and the payslip leaves the employee’s list', async () => {
    await http()
      .post(api(`/runs/${run.id}/reopen`))
      .set(bearer(manager))
      .send({ reason: 'Засвар' })
      .expect(403);
    // Reopening is the approver's (ADR-0359 #10).
    await http()
      .post(api(`/runs/${run.id}/reopen`))
      .set(bearer(hr))
      .send({ reason: 'Засвар' })
      .expect(403);
    await http()
      .post(api(`/runs/${run.id}/reopen`))
      .set(bearer(accountant))
      .send({ reason: ' ' })
      .expect(422);
    const reopened = await http()
      .post(api(`/runs/${run.id}/reopen`))
      .set(bearer(accountant))
      .send({ reason: 'Урьдчилгаа буруу бүртгэсэн' })
      .expect(200);
    expect(reopened.body).toMatchObject({
      status: 'DRAFT',
      reopenReason: 'Урьдчилгаа буруу бүртгэсэн',
    });
    await http()
      .post(api(`/runs/${run.id}/reopen`))
      .set(bearer(accountant))
      .send({ reason: 'Дахин' })
      .expect(409);
    // A month that is open again gives no report: its figures still move.
    await http()
      .get(api(`/runs/${run.id}/bank-transfer.xlsx`))
      .set(bearer(accountant))
      .expect(409);
    await http()
      .get(api(`/me/payslips/${MONTH}`))
      .set(bearer(insuredToken))
      .expect(404);

    // The wrong advance is voided and typed again; the draft follows at once.
    await http()
      .post(api(`/advances/${advanceId}/void`))
      .set(bearer(hr))
      .send({ reason: 'Буруу дүн' })
      .expect(200);
    expect(lineOf(await getRun(), insured).advance).toBe('0.00');
    await http()
      .post(api('/advances'))
      .set(bearer(hr))
      .set(idempotency())
      .send({ userId: insured.id, month: MONTH, amount: '250000', paidOn: '2026-10-15' })
      .expect(201);
    const line = lineOf(await getRun(), insured);
    expect(line.advance).toBe('250000.00');
    expect(line.advances).toHaveLength(1);
    const live = await http()
      .get(api('/advances'))
      .query({ month: MONTH })
      .set(bearer(hr))
      .expect(200);
    expect(live.body).toHaveLength(1);
    const all = await http()
      .get(api('/advances'))
      .query({ month: MONTH, includeVoided: true })
      .set(bearer(hr))
      .expect(200);
    expect(all.body).toHaveLength(2);

    await http()
      .post(api(`/runs/${run.id}/submit`))
      .set(bearer(hr))
      .expect(200);
    const again = await http()
      .post(api(`/runs/${run.id}/approve`))
      .set(bearer(accountant))
      .expect(200);
    expect(again.body).toMatchObject({ status: 'APPROVED' });

    const asApp = await connectAs('app');
    try {
      const audit = await asApp.query<{ action: string; count: string }>(
        `SELECT action, count(*)::text AS count FROM audit_log
          WHERE entity = 'payroll_run' AND entity_id = $1 GROUP BY action`,
        [String(run.id)],
      );
      const counts = Object.fromEntries(audit.rows.map((row) => [row.action, row.count]));
      expect(counts).toMatchObject({
        CREATE: '1',
        RECOMPUTE: '3',
        SUBMIT: '3',
        RETURN_TO_DRAFT: '1',
        APPROVE: '2',
        REOPEN: '1',
      });
      const scores = await asApp.query(
        `SELECT 1 FROM audit_log WHERE entity = 'payroll_line_item' AND action = 'SCORE'`,
      );
      expect(scores.rowCount).toBeGreaterThanOrEqual(2);
    } finally {
      await asApp.end();
    }
  });

  it('splits a newcomer’s fixed salary by the workdays and reads their attendance from the day they joined', async () => {
    const SEPTEMBER = '2026-09';
    const joiner = await seedUser(app);
    const card = {
      firstName: 'Шинэ',
      lastName: 'Ажилтан',
      phone: (joiner.phone ?? '').replace('+976', ''),
      position: 'Кассчин',
      divisionId: null,
      employmentType: 'PERMANENT',
      gender: null,
      scheduleId: null,
    };
    const joinedOn = (employedOn: string) =>
      http()
        .put(`/api/v1/hr/staff/${joiner.id}`)
        .set(bearer(hr))
        .send({ ...card, employedOn })
        .expect(200);
    // Joined on Wednesday 16 September: 11 of the month's 22 Monday-to-Friday workdays.
    await joinedOn('2026-09-16');
    await http()
      .put(`/api/v1/hr/employees/${joiner.id}`)
      .set(bearer(hr))
      .send({
        tracked: true,
        workStart: '09:00',
        workEnd: '18:00',
        graceMinutes: 10,
        workdays: '1111100',
        siteIds: [],
      })
      .expect(200);
    await http()
      .put(api(`/terms/${joiner.id}`))
      .set(bearer(hr))
      .send({ paysSocialInsurance: false, active: true })
      .expect(200);
    await seedSalary(joiner.id, SEPTEMBER, '1000000', '200000');
    const weekdays = Array.from({ length: 30 }, (_, index) => index + 1).filter(
      (day) => new Date(Date.UTC(2026, 8, day)).getUTCDay() % 6 !== 0,
    );
    expect(weekdays).toHaveLength(22);
    // On time on every workday from the 16th on; nothing before it.
    for (const day of weekdays.filter((one) => one >= 16)) {
      await punchIn(joiner.id, day, '08:55', SEPTEMBER);
    }

    const created = await http()
      .post(api('/runs'))
      .set(bearer(hr))
      .set(idempotency())
      .send({ month: SEPTEMBER })
      .expect(201);
    let september = created.body as RunJson;
    const line = lineOf(september, joiner);
    // The owner's rule: 1,000,000 × 11 ÷ 22 = 500,000; the KPI stays whole (200,000), and the
    // attendance counts 11 of 11 workdays, not 11 of 22.
    expect(line).toMatchObject({
      baseSalary: '500000.00',
      monthlySalary: '1000000.00',
      salaryDays: 11,
      salaryMonthDays: 22,
      workdays: 11,
      attendedDays: 11,
      lateDays: 0,
      gross: '700000.00',
      net: '700000.00',
    });
    expect(kpiOf(line)).toMatchObject({
      amount: '200000.00',
      scorePercent: '100',
      earned: '200000.00',
    });
    // Someone employed the whole month is paid whole.
    const whole = lineOf(september, insured);
    expect(whole.salaryDays).toBe(whole.salaryMonthDays);
    expect(whole.baseSalary).toBe(whole.monthlySalary);
    // The run's total is the salaries paid.
    const paid = september.lines.reduce((total, one) => total + Number(one.baseSalary), 0);
    expect(
      Number((september as RunJson & { totals: { baseSalary: string } }).totals.baseSalary),
    ).toBe(paid);

    // HR corrects the card; a recompute of the draft reads the span again: 8 of 22 workdays.
    await joinedOn('2026-09-21');
    const moved = await http()
      .post(api(`/runs/${september.id}/recompute`))
      .set(bearer(hr))
      .send({})
      .expect(200);
    expect(lineOf(moved.body as RunJson, joiner)).toMatchObject({
      baseSalary: '363636.36',
      salaryDays: 8,
      salaryMonthDays: 22,
      workdays: 8,
      attendedDays: 8,
    });
    await joinedOn('2026-09-16');
    september = (
      await http()
        .post(api(`/runs/${september.id}/recompute`))
        .set(bearer(hr))
        .send({})
        .expect(200)
    ).body as RunJson;
    expect(lineOf(september, joiner)).toMatchObject({ baseSalary: '500000.00', salaryDays: 11 });

    // Approved, the line is frozen: a later change of the card moves nothing.
    const manual = september.lines.flatMap((one) =>
      one.items.filter((item) => item.source === 'MANUAL').map((item) => item.id),
    );
    if (manual.length > 0) {
      await http()
        .put(api(`/scoring/runs/${september.id}/scores`))
        .set(bearer(hr))
        .send({ scores: manual.map((itemId) => ({ itemId, scorePercent: '100' })) })
        .expect(200);
    }
    await http()
      .post(api(`/runs/${september.id}/submit`))
      .set(bearer(hr))
      .expect(200);
    await http()
      .post(api(`/runs/${september.id}/approve`))
      .set(bearer(accountant))
      .expect(200);
    await joinedOn('2026-09-01');
    await http()
      .post(api(`/runs/${september.id}/recompute`))
      .set(bearer(hr))
      .send({})
      .expect(409);
    const approved = (
      await http()
        .get(api(`/runs/${september.id}`))
        .set(bearer(hr))
        .expect(200)
    ).body as RunJson;
    expect(lineOf(approved, joiner)).toMatchObject({
      baseSalary: '500000.00',
      monthlySalary: '1000000.00',
      salaryDays: 11,
      salaryMonthDays: 22,
      net: '700000.00',
    });
    // The employee reads the same split on their payslip.
    const joinerToken = (await login(app, joiner)).accessToken;
    const slip = (
      await http()
        .get(api(`/me/payslips/${SEPTEMBER}`))
        .set(bearer(joinerToken))
        .expect(200)
    ).body as LineJson;
    expect(slip).toMatchObject({
      baseSalary: '500000.00',
      monthlySalary: '1000000.00',
      salaryDays: 11,
      salaryMonthDays: 22,
    });
    const asApp = await connectAs('app');
    try {
      expect(
        await sqlStateOf(
          asApp.query('UPDATE payroll_lines SET salary_days = 10 WHERE id = $1', [
            lineOf(approved, joiner).id,
          ]),
        ),
      ).toBe('23514');
    } finally {
      await asApp.end();
    }
    await http()
      .get(api(`/runs/${september.id}/export.xlsx`))
      .set(bearer(hr))
      .expect(200);
  });
});
