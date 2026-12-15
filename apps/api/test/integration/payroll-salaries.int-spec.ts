import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { addMonths, businessDate } from '@tugeel/shared/time';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { inTransaction } from '../../src/common/db/transaction';
import { PayrollRunsService } from '../../src/modules/payroll/services/payroll-runs.service';
import { connectAs, createHttpApp, sqlStateOf } from '../harness/apps';
import { idempotency } from '../harness/catalog';
import { bearer, login, seedUser, type SeededUser, uniquePhone } from '../harness/identity';

interface SalaryJson {
  effectiveMonth: string;
  baseSalary: string;
  kpiAmount: string;
  total: string;
}
interface TermsJson {
  userId: number;
  hasTerms: boolean;
  baseSalary: string;
  kpiAmount: string;
  monthlyTotal: string;
  salaryMonth: string;
  nextBaseSalary: string | null;
  nextKpiAmount: string | null;
  nextEffectiveMonth: string | null;
  history: SalaryJson[];
}
interface LineJson {
  userId: number;
  baseSalary: string;
  items: { key: string; amount: string; scorePercent: string | null; earned: string }[];
  gross: string;
}
interface RunJson {
  id: number;
  status: string;
  lines: LineJson[];
}

/** The salary copy of migration 0209, read from the migration itself (ADR-0359 #2). */
function copySelect(): string {
  const sql = readFileSync(
    join(__dirname, '../../src/db/migrations/0209_payroll_salaries_bank.sql'),
    'utf8',
  );
  const begin = sql.indexOf('-- copy:select:begin');
  const end = sql.indexOf('-- copy:select:end');
  if (begin < 0 || end < begin) throw new Error('copy markers missing in migration 0209');
  return sql.slice(begin, end);
}

/**
 * Salaries on the employee (ADR-0359): the migration's copy of the old resolution (personal
 * override > position rate > the terms' own amount, KPI = the sum of the old items), a change
 * from the next month or into this month's draft, approved months closed, and nothing deleted.
 */
describe('payroll salaries on the employee', () => {
  let app: NestExpressApplication;
  let db: Db;
  let admin: string;
  let office: string;
  const http = () => request(app.getHttpServer());
  const api = (path: string) => `/api/v1/payroll${path}`;
  const month = businessDate().slice(0, 7);
  const nextMonth = addMonths(`${month}-01`, 1).slice(0, 7);
  const termsOf = async (userId: number): Promise<TermsJson> =>
    (
      await http()
        .get(api(`/terms/${userId}`))
        .set(bearer(admin))
        .expect(200)
    ).body as TermsJson;
  const staff = async (phone: string, positionId: number): Promise<number> =>
    (
      (
        await http()
          .post('/api/v1/hr/staff')
          .set(bearer(admin))
          .set(idempotency())
          .send({
            firstName: 'Salary',
            lastName: 'Copy',
            phone,
            positionId,
            position: null,
            divisionId: null,
            employmentType: 'PERMANENT',
            gender: null,
            employedOn: null,
            scheduleId: null,
            password: 'Salary-2026',
          })
          .expect(201)
      ).body as { userId: number }
    ).userId;

  beforeAll(async () => {
    app = await createHttpApp();
    db = app.get<Db>(DB);
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    office = (await login(app, await seedUser(app, { roles: ['OFFICE'] }))).accessToken;
  });
  afterAll(async () => {
    await app.close();
  });

  it('copies the old salaries exactly as the old rules paid them', async () => {
    const position = async (name: string) =>
      (
        (
          await http()
            .post('/api/v1/hr/positions')
            .set(bearer(admin))
            .send({ name, permissions: ['sales.orders.read'], grantsAdmin: false })
            .expect(201)
        ).body as { id: number }
      ).id;
    const rated = await position('Copy rated position');
    const unrated = await position('Copy unrated position');
    const onRate = await staff(uniquePhone(), rated);
    const overridden = await staff(uniquePhone(), rated);
    const unpaid = await staff(uniquePhone(), unrated);
    const legacyOnly = await staff(uniquePhone(), unrated);
    const asMigrator = await connectAs('migrator');
    try {
      // The old world: a position rate now and a raise next month, a personal override, terms.
      await asMigrator.query(
        `INSERT INTO hr_position_salaries (position_id, effective_month, base_salary)
         VALUES ($1, $2, 1000000), ($1, $3, 1200000)`,
        [rated, month, nextMonth],
      );
      await asMigrator.query(
        `INSERT INTO payroll_salary_overrides (user_id, effective_month, base_salary)
         VALUES ($1, $2, 800000)`,
        [overridden, nextMonth],
      );
      await asMigrator.query(
        `INSERT INTO payroll_terms (user_id, base_salary, pays_social_insurance, items, active,
                                    position_legacy_salary)
         VALUES ($1, 0, true, $2::jsonb, true, false),
                ($3, 0, true, '[]'::jsonb, true, false),
                ($4, 650000, false, $5::jsonb, true, true)
         ON CONFLICT (user_id) DO UPDATE
            SET base_salary = EXCLUDED.base_salary, items = EXCLUDED.items,
                position_legacy_salary = EXCLUDED.position_legacy_salary`,
        [
          onRate,
          JSON.stringify([
            { key: 'a', name: 'Чанар', source: 'MANUAL', amount: '300000', sort: 0 },
            { key: 'b', name: 'Ирц', source: 'ATTENDANCE', amount: '200000.50', sort: 1 },
          ]),
          unpaid,
          legacyOnly,
          JSON.stringify([{ key: 'c', name: 'План', source: 'MANUAL', amount: '50000', sort: 0 }]),
        ],
      );
      const copied = await asMigrator.query<{
        user_id: string;
        effective_month: string;
        base_salary: string;
        kpi_amount: string;
      }>(copySelect());
      // Other suites leave DRAFT runs for earlier months; what matters is the salary each person
      // has in force this month and next, and that a month repeating the one before is not copied.
      const inForce = (userId: number, at: string) => {
        const row = copied.rows
          .filter((entry) => Number(entry.user_id) === userId && entry.effective_month <= at)
          .sort((x, y) => y.effective_month.localeCompare(x.effective_month))[0];
        return row ? { base: Number(row.base_salary), kpi: Number(row.kpi_amount) } : null;
      };
      const rowsFrom = (userId: number) =>
        copied.rows.filter(
          (entry) => Number(entry.user_id) === userId && entry.effective_month >= month,
        ).length;
      // The position's rate, then its raise; the KPI is the old items' sum.
      expect(inForce(onRate, month)).toEqual({ base: 1000000, kpi: 500000.5 });
      expect(inForce(onRate, nextMonth)).toEqual({ base: 1200000, kpi: 500000.5 });
      expect(rowsFrom(onRate)).toBe(2);
      // The position's rate until the personal override starts, which then wins over the raise.
      expect(inForce(overridden, month)).toEqual({ base: 1000000, kpi: 0 });
      expect(inForce(overridden, nextMonth)).toEqual({ base: 800000, kpi: 0 });
      expect(rowsFrom(overridden)).toBe(2);
      // A month repeating the one before is not copied again.
      expect(rowsFrom(legacyOnly)).toBe(1);
      // A position with no rate keeps the terms' own amount where the old rules did (legacy flag).
      expect(inForce(legacyOnly, month)).toEqual({ base: 650000, kpi: 50000 });
      expect(inForce(legacyOnly, nextMonth)).toEqual({ base: 650000, kpi: 50000 });
      // A position with no rate and no legacy flag paid nothing: nothing is copied.
      expect(copied.rows.some((entry) => Number(entry.user_id) === unpaid)).toBe(false);
    } finally {
      await asMigrator.end();
    }
  });

  it('sets base and KPI from the next month without touching this month', async () => {
    const person = await seedUser(app);
    const first = await http()
      .put(api(`/terms/${person.id}/salary`))
      .set(bearer(admin))
      .send({ baseSalary: '1500000', kpiAmount: '400000', effective: 'THIS_MONTH' })
      .expect(200);
    const salaryMonth = (first.body as TermsJson).salaryMonth;
    expect([month, addMonths(`${month}-01`, -1).slice(0, 7)]).toContain(salaryMonth);
    expect(first.body).toMatchObject({
      hasTerms: true,
      baseSalary: '1500000.00',
      kpiAmount: '400000.00',
      monthlyTotal: '1900000.00',
    });
    const after = addMonths(`${salaryMonth}-01`, 1).slice(0, 7);
    const raised = (
      await http()
        .put(api(`/terms/${person.id}/salary`))
        .set(bearer(admin))
        .send({ baseSalary: '1700000', kpiAmount: '400000', effective: 'NEXT_MONTH' })
        .expect(200)
    ).body as TermsJson;
    expect(raised).toMatchObject({
      baseSalary: '1500000.00',
      nextBaseSalary: '1700000.00',
      nextKpiAmount: '400000.00',
      nextEffectiveMonth: after,
    });
    // A second save for the same month replaces the scheduled change: one row a month.
    const again = await http()
      .put(api(`/terms/${person.id}/salary`))
      .set(bearer(admin))
      .send({ baseSalary: '1800000', kpiAmount: '0', effective: 'NEXT_MONTH' })
      .expect(200);
    expect((again.body as TermsJson).history).toEqual([
      { effectiveMonth: after, baseSalary: '1800000.00', kpiAmount: '0.00', total: '1800000.00' },
      {
        effectiveMonth: salaryMonth,
        baseSalary: '1500000.00',
        kpiAmount: '400000.00',
        total: '1900000.00',
      },
    ]);
    for (const bad of [
      { baseSalary: '1', kpiAmount: '0', effective: 'LAST_MONTH' },
      { baseSalary: '1', kpiAmount: '-1', effective: 'NEXT_MONTH' },
      { baseSalary: 'abc', kpiAmount: '0', effective: 'NEXT_MONTH' },
    ]) {
      await http()
        .put(api(`/terms/${person.id}/salary`))
        .set(bearer(admin))
        .send(bad)
        .expect(422);
    }
    await http()
      .put(api(`/terms/${person.id}/salary`))
      .set(bearer(office))
      .send({ baseSalary: '1', kpiAmount: '0', effective: 'NEXT_MONTH' })
      .expect(403);
    // The audit says that the salary changed, never by how much; history is never deleted.
    const asApp = await connectAs('app');
    try {
      const audit = await asApp.query<{ after: unknown }>(
        `SELECT after FROM audit_log WHERE entity = 'payroll_salary' AND entity_id = $1`,
        [String(person.id)],
      );
      expect(audit.rowCount).toBe(3);
      expect(JSON.stringify(audit.rows)).not.toMatch(/1500000|1700000|1800000|400000/);
      expect(
        await sqlStateOf(
          asApp.query('DELETE FROM payroll_salaries WHERE user_id = $1', [person.id]),
        ),
      ).toBe('42501');
      expect(
        await sqlStateOf(
          asApp.query(
            'UPDATE payroll_salaries SET effective_month = $2 WHERE user_id = $1 AND effective_month = $3',
            [person.id, '2030-01', after],
          ),
        ),
      ).toBe('23514');
    } finally {
      await asApp.end();
    }
    expect(await termsOf(person.id)).toMatchObject({ baseSalary: '1500000.00' });
  });

  it('puts a change into a draft month’s line at once, KPI scored 100 %, and closes approved months', async () => {
    // A past month no other suite uses: the run is made first, with no salary yet.
    const MONTH = '2025-04';
    const person: SeededUser = await seedUser(app);
    const created = (
      await http()
        .post(api('/runs'))
        .set(bearer(admin))
        .set(idempotency())
        .send({ month: MONTH })
        .expect(201)
    ).body as RunJson;
    expect(created.lines.find((line) => line.userId === person.id)).toBeUndefined();
    const runs = app.get(PayrollRunsService);
    await inTransaction(db, async (tx) => {
      await tx.execute(
        sql`INSERT INTO payroll_salaries (user_id, effective_month, base_salary, kpi_amount)
            VALUES (${person.id}, ${MONTH}, 900000, 100000)`,
      );
      await runs.salaryChangedInTx(tx, MONTH, person.id);
    });
    const draft = (
      await http()
        .get(api(`/runs/${created.id}`))
        .set(bearer(admin))
        .expect(200)
    ).body as RunJson;
    const line = draft.lines.find((entry) => entry.userId === person.id);
    expect(line).toMatchObject({ baseSalary: '900000.00', gross: '1000000.00' });
    expect(line?.items).toEqual([
      expect.objectContaining({
        key: 'kpi',
        amount: '100000.00',
        scorePercent: '100',
        earned: '100000.00',
      }),
    ]);
    await http()
      .post(api(`/runs/${created.id}/submit`))
      .set(bearer(admin))
      .expect(200);
    await http()
      .post(api(`/runs/${created.id}/approve`))
      .set(bearer(admin))
      .expect(200);
    await expect(
      inTransaction(db, (tx) => runs.salaryChangedInTx(tx, MONTH, person.id)),
    ).rejects.toMatchObject({ code: 'DOC_STATE_INVALID' });
    const asApp = await connectAs('app');
    try {
      expect(
        await sqlStateOf(
          asApp.query(
            'UPDATE payroll_salaries SET base_salary = 1 WHERE user_id = $1 AND effective_month = $2',
            [person.id, MONTH],
          ),
        ),
      ).toBe('23514');
    } finally {
      await asApp.end();
    }
  });
});
