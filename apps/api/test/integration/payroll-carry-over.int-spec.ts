import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { inTransaction } from '../../src/common/db/transaction';
import { systemActor } from '../../src/modules/identity';
import {
  type PayrollSourceDeductionInput,
  PayrollSourceDeductionsService,
} from '../../src/modules/payroll/services/payroll-source-deductions.service';
import { connectAs, createHttpApp } from '../harness/apps';
import { idempotency } from '../harness/catalog';
import { bearer, login, seedUser, type SeededUser } from '../harness/identity';

interface SourceEntryJson {
  id: number;
  name: string;
  sourceKind: string;
  carriedGroup: string | null;
  sourceReference: string;
  amount: string;
}
interface LineJson {
  id: number;
  userId: number;
  deductions: string;
  deductionsExpiry: string;
  deductionsCount: string;
  deductionsOther: string;
  carried: string;
  net: string;
  sourceDeductions: SourceEntryJson[];
}
interface RunJson {
  id: number;
  status: string;
  newDeductions: number;
  totals: { deductions: string; carried: string; net: string };
  lines: LineJson[];
}
interface SourceJson extends SourceEntryJson {
  assignedMonth: string | null;
  reversesId: number | null;
  state: string;
}

/**
 * ADR-0359 #6–#9: deductions by group, the net never below zero, what the pay did not cover
 * carried to the next month on approval (the newest first, «Бусад» before the expiry loss),
 * reversed on reopen, and a reopen refused once the next approved month took it.
 */
describe('payroll deduction groups and the carry-over', () => {
  let app: NestExpressApplication;
  let db: Db;
  let sources: PayrollSourceDeductionsService;
  let admin: string;
  let person: SeededUser;
  const http = () => request(app.getHttpServer());
  const api = (path: string) => `/api/v1/payroll${path}`;
  // Past months no other suite uses.
  const MAY = '2025-05';
  const JUNE = '2025-06';
  const actor = systemActor('payroll carry-over integration');
  const record = (input: PayrollSourceDeductionInput) =>
    inTransaction(db, (tx) => sources.recordInTx(tx, actor, input));
  const sale = (key: string, amount: string) =>
    record({
      sourceKind: 'EXPIRY_SALE',
      sourceKey: key,
      sourceReference: key.toUpperCase(),
      requestedMonth: MAY,
      allocations: [{ userId: person.id, amount }],
    });
  const createRun = async (month: string): Promise<RunJson> =>
    (
      await http()
        .post(api('/runs'))
        .set(bearer(admin))
        .set(idempotency())
        .send({ month })
        .expect(201)
    ).body as RunJson;
  const getRun = async (id: number): Promise<RunJson> =>
    (
      await http()
        .get(api(`/runs/${id}`))
        .set(bearer(admin))
        .expect(200)
    ).body as RunJson;
  const lineOf = (run: RunJson): LineJson => {
    const found = run.lines.find((line) => line.userId === person.id);
    if (!found) throw new Error(`no line for ${person.id}`);
    return found;
  };
  const sourcesOf = async (month: string): Promise<SourceJson[]> =>
    (
      await http()
        .get(api('/source-deductions'))
        .query({ month, userId: person.id })
        .set(bearer(admin))
        .expect(200)
    ).body as SourceJson[];

  beforeAll(async () => {
    app = await createHttpApp();
    db = app.get<Db>(DB);
    sources = app.get(PayrollSourceDeductionsService);
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    person = await seedUser(app);
    const asApp = await connectAs('app');
    try {
      await asApp.query(
        `INSERT INTO payroll_salaries (user_id, effective_month, base_salary, kpi_amount, updated_by)
         VALUES ($1, $2, 100000, 0, $1)`,
        [person.id, MAY],
      );
    } finally {
      await asApp.end();
    }
    // No social insurance and so no income tax: the pay before deductions is the salary itself.
    await http()
      .put(api(`/terms/${person.id}`))
      .set(bearer(admin))
      .send({ paysSocialInsurance: false, active: true })
      .expect(200);
  });

  afterAll(async () => {
    await app.close();
  });

  let may: RunJson;
  let june: RunJson;
  let newestSaleId: number;

  it('caps the deductions to the pay, carrying «Бусад» first and then the newest expiry loss', async () => {
    may = await createRun(MAY);
    expect(lineOf(may)).toMatchObject({ net: '100000.00', deductions: '0.00', carried: '0.00' });
    await sale('expiry:sale:may-1', '60000');
    const added = await http()
      .post(api(`/runs/${may.id}/lines/${lineOf(may).id}/adjustments`))
      .set(bearer(admin))
      .set(idempotency())
      .send({ kind: 'DEDUCTION', name: 'Түлхүүр гээсэн', amount: '30000', taxable: false })
      .expect(201);
    expect(added.body).toMatchObject({
      deductions: '90000.00',
      deductionsExpiry: '60000.00',
      deductionsOther: '30000.00',
      carried: '0.00',
      net: '10000.00',
    });
    newestSaleId = (await sale('expiry:sale:may-2', '45000'))[0]!.id;
    may = await getRun(may.id);
    // 135 000 owed on 100 000 of pay: «Бусад» 30 000 waits, then 5 000 of the newest sale.
    expect(lineOf(may)).toMatchObject({
      deductions: '100000.00',
      deductionsExpiry: '100000.00',
      deductionsCount: '0.00',
      deductionsOther: '0.00',
      carried: '35000.00',
      net: '0.00',
    });
    expect(may.totals).toMatchObject({ carried: '35000.00', net: '0.00' });
    // Both sales came in after the run was computed.
    expect(may.newDeductions).toBe(2);
  });

  it('settles the month on approval and makes the uncovered part next month’s deduction', async () => {
    await http()
      .post(api(`/runs/${may.id}/submit`))
      .set(bearer(admin))
      .expect(200);
    may = (
      await http()
        .post(api(`/runs/${may.id}/approve`))
        .set(bearer(admin))
        .expect(200)
    ).body as RunJson;
    expect(may).toMatchObject({ status: 'APPROVED', newDeductions: 0 });
    expect(lineOf(may)).toMatchObject({ deductions: '100000.00', carried: '35000.00' });
    expect((await sourcesOf(MAY)).every((row) => row.state === 'SETTLED')).toBe(true);
    const carried = await sourcesOf(JUNE);
    expect(carried.map((row) => [row.carriedGroup, row.amount, row.state]).sort()).toEqual([
      ['EXPIRY', '5000.00', 'WAITING_RUN'],
      ['OTHER', '30000.00', 'WAITING_RUN'],
    ]);
    const client = await connectAs('admin');
    try {
      const rows = await client.query<{ carried_group: string; carried_from_id: string | null }>(
        `SELECT carried_group, carried_from_id FROM payroll_source_deductions
         WHERE source_kind = 'CARRY_OVER' AND user_id = $1 ORDER BY carried_group`,
        [person.id],
      );
      expect(rows.rows.map((row) => [row.carried_group, row.carried_from_id])).toEqual([
        ['EXPIRY', String(newestSaleId)],
        ['OTHER', null],
      ]);
    } finally {
      await client.end();
    }
    june = await createRun(JUNE);
    const line = lineOf(june);
    expect(line).toMatchObject({
      deductions: '35000.00',
      deductionsExpiry: '5000.00',
      deductionsOther: '30000.00',
      carried: '0.00',
      net: '65000.00',
    });
    expect(line.sourceDeductions.map((entry) => [entry.sourceKind, entry.name])).toEqual([
      ['CARRY_OVER', 'Өмнөх сараас шилжсэн суутгал'],
      ['CARRY_OVER', 'Өмнөх сараас шилжсэн суутгал'],
    ]);

    // The staff app (ADR-0359 #12): the employee sees what is still to come, May's settled
    // deductions are on the approved payslip and leave the list; nobody sees anyone else's.
    const own = (await login(app, person)).accessToken;
    const pending = (await http().get(api('/me/pending-deductions')).set(bearer(own)).expect(200))
      .body as { sourceKind: string; carriedGroup: string | null; amount: string; month: string }[];
    expect(
      pending.map((row) => [row.sourceKind, row.carriedGroup, row.amount, row.month]).sort(),
    ).toEqual([
      ['CARRY_OVER', 'EXPIRY', '5000.00', JUNE],
      ['CARRY_OVER', 'OTHER', '30000.00', JUNE],
    ]);
    expect(pending[0]).not.toHaveProperty('userId');
    expect(
      (await http().get(api('/me/pending-deductions')).set(bearer(admin)).expect(200)).body,
    ).toEqual([]);
  });

  it('reverses the carry on reopen, carries again on reapproval, and refuses once June took it', async () => {
    const reopen = () =>
      http()
        .post(api(`/runs/${may.id}/reopen`))
        .set(bearer(admin))
        .send({ reason: 'Залруулга' });
    await reopen().expect(200);
    june = await getRun(june.id);
    expect(lineOf(june)).toMatchObject({ deductions: '0.00', net: '100000.00' });
    expect(lineOf(await getRun(may.id))).toMatchObject({ carried: '35000.00', net: '0.00' });
    await http()
      .post(api(`/runs/${may.id}/submit`))
      .set(bearer(admin))
      .expect(200);
    await http()
      .post(api(`/runs/${may.id}/approve`))
      .set(bearer(admin))
      .expect(200);
    june = await getRun(june.id);
    expect(lineOf(june)).toMatchObject({ deductions: '35000.00', net: '65000.00' });
    // Four carries and two reversals: the open ones net to the 35 000 of the last approval.
    const rows = await sourcesOf(JUNE);
    expect(rows).toHaveLength(6);
    expect(rows.filter((row) => row.reversesId !== null)).toHaveLength(2);
    await http()
      .post(api(`/runs/${june.id}/submit`))
      .set(bearer(admin))
      .expect(200);
    await http()
      .post(api(`/runs/${june.id}/approve`))
      .set(bearer(admin))
      .expect(200);
    await reopen().expect(409);
  });
});
