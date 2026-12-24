import type { NestExpressApplication } from '@nestjs/platform-express';
import { weekStart } from '@tugeel/shared/hr';
import { addDays, businessDate } from '@tugeel/shared/time';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { connectAs, createHttpApp, sqlStateOf } from '../harness/apps';
import { idempotency } from '../harness/catalog';
import { bearer, login, seedUser, type SeededUser, uniquePhone } from '../harness/identity';

interface CellJson {
  date: string;
  source: string;
  works: boolean;
  start: string | null;
  end: string | null;
  minutes: number;
}
interface BoardJson {
  shifts: { name: string; start: string; end: string; breakMinutes: number }[];
  people: { userId: number; editable: boolean; days: CellJson[] }[];
}
interface SwapJson {
  id: number;
  status: string;
  mayAnswer: boolean;
  mayDecide: boolean;
  mayCancel: boolean;
  days: { date: string; own: CellJson; peer: CellJson }[];
}
interface RequestTypeJson {
  id: number;
  name: string;
  group: string;
  color: string;
  wholeDays: boolean;
  paid: boolean;
  active: boolean;
  sort: number;
}
interface RunJson {
  id: number;
  lines: {
    userId: number;
    baseSalary: string;
    gross: string;
    attendanceCut: string;
    attendanceBasis: {
      from: string | null;
      to: string | null;
      monthMinutes: number;
      missedMinutes: number;
      days: { date: string; minutes: number; kind: string }[];
      unplannedDays: number;
    } | null;
  }[];
}

const MORNING = { start: '09:00', end: '16:00', breakMinutes: 0 };
const EVENING = { start: '16:00', end: '22:00', breakMinutes: 0 };

/**
 * «Ээлжийн хуваарь» (ADR-0391): a leader types the shifts of the people whose cards name them, two
 * people swap days by agreement and approval, the leader decides the time requests of their people,
 * and the salary leaves out the planned hours missed. Synthetic data.
 */
describe('hr: the shift roster', () => {
  let app: NestExpressApplication;
  let db: Db;
  let admin: string;
  let leader: SeededUser;
  let leaderToken: string;
  let ann: SeededUser;
  let annToken: string;
  let ben: SeededUser;
  let benToken: string;
  let other: SeededUser;
  let otherToken: string;
  let sellerPosition: number;
  const http = () => request(app.getHttpServer());
  const today = businessDate();
  // A whole week to come, so nothing in it is past.
  const monday = addDays(weekStart(today), 7);
  const day = (index: number) => addDays(monday, index);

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
  const staff = async (
    firstName: string,
    positionId: number,
    onRoster?: boolean,
  ): Promise<SeededUser> => {
    const phone = uniquePhone();
    const password = 'Roster-2026';
    const body = (
      await http()
        .post('/api/v1/hr/staff')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          firstName,
          lastName: 'Roster',
          phone,
          positionId,
          position: null,
          divisionId: null,
          employmentType: 'PERMANENT',
          gender: null,
          employedOn: null,
          scheduleId: null,
          onRoster,
          password,
        })
        .expect(201)
    ).body as { userId: number };
    return { id: body.userId, username: phone, phone, password };
  };
  const board = async (token: string, from = monday, to = day(6)): Promise<BoardJson> =>
    (await http().get('/api/v1/hr/roster').query({ from, to }).set(bearer(token)).expect(200))
      .body as BoardJson;
  const daysOf = async (userId: number, from = monday, to = day(6)): Promise<CellJson[]> => {
    const person = (await board(admin, from, to)).people.find((entry) => entry.userId === userId);
    if (!person) throw new Error(`no person ${userId}`);
    return person.days;
  };
  const lead = (userId: number) =>
    http()
      .put(`/api/v1/hr/staff/${userId}/manager`)
      .set(bearer(admin))
      .send({ managerUserId: leader.id })
      .expect(200);
  const setMember = (token: string, userId: number, onRoster: boolean, expected = 200) =>
    http()
      .put(`/api/v1/hr/staff/${userId}/roster`)
      .set(bearer(token))
      .send({ onRoster })
      .expect(expected);
  const save = (token: string, cells: Record<string, unknown>[], expected = 204) =>
    http().put('/api/v1/hr/roster').set(bearer(token)).send({ cells }).expect(expected);
  const swap = (token: string, body: Record<string, unknown>, expected = 201) =>
    http()
      .post('/api/v1/hr/shift-swaps')
      .set(bearer(token))
      .set(idempotency())
      .send(body)
      .expect(expected);
  const act = (token: string, id: number, path: string, body: object, expected = 200) =>
    http()
      .post(`/api/v1/hr/shift-swaps/${id}/${path}`)
      .set(bearer(token))
      .send(body)
      .expect(expected);

  beforeAll(async () => {
    app = await createHttpApp();
    db = app.get<Db>(DB);
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const stamp = Date.now().toString(36);
    const leaderPosition = await position(`Leader ${stamp}`, ['hr.team.manage']);
    sellerPosition = await position(`Seller ${stamp}`, []);
    leader = await staff('Leader', leaderPosition);
    ann = await staff('Ann', sellerPosition);
    ben = await staff('Ben', sellerPosition);
    other = await staff('Other', sellerPosition);
    for (const user of [ann, ben]) {
      await lead(user.id);
      await setMember(admin, user.id, true);
    }
    leaderToken = (await login(app, leader)).accessToken;
    annToken = (await login(app, ann)).accessToken;
    benToken = (await login(app, ben)).accessToken;
    otherToken = (await login(app, other)).accessToken;
  });
  afterAll(async () => {
    await app.close();
  });

  it('shows a leader their own people and lets them name the shifts', async () => {
    const seen = await board(leaderToken);
    expect(seen.people.map((person) => person.userId).sort()).toEqual([ann.id, ben.id].sort());
    expect(seen.people.every((person) => person.editable)).toBe(true);
    expect(seen.people[0]?.days.map((cell) => cell.source)).toEqual(Array(7).fill('COMPANY'));
    expect(seen.shifts.map((shift) => [shift.start, shift.end])).toEqual([
      ['09:00', '16:00'],
      ['16:00', '22:00'],
    ]);
    await http()
      .get('/api/v1/hr/roster')
      .query({ from: monday, to: day(6) })
      .set(bearer(annToken))
      .expect(403);

    const shifts = [
      { name: ' Morning ', ...MORNING },
      { name: 'Evening', ...EVENING },
    ];
    const put = (token: string, body: object[], expected: number) =>
      http()
        .put('/api/v1/hr/roster/shifts')
        .set(bearer(token))
        .send({ shifts: body })
        .expect(expected);
    await put(annToken, shifts, 403);
    await put(leaderToken, [...shifts, { name: 'MORNING', ...EVENING }], 422);
    await put(leaderToken, [{ name: 'Night', start: '22:00', end: '06:00', breakMinutes: 0 }], 422);
    await put(leaderToken, shifts, 200);
    expect((await board(leaderToken)).shifts.map((shift) => shift.name)).toEqual([
      'Morning',
      'Evening',
    ]);
  });

  it('keeps only the people who work by the roster on it (ADR-0396)', async () => {
    const fixed = await staff('Fixed', sellerPosition);
    await lead(fixed.id);
    const listed = async (token: string, from = monday, to = day(6)) =>
      (await board(token, from, to)).people.map((person) => person.userId);
    const shift = (date: string) => ({ userId: fixed.id, date, kind: 'SHIFT', shift: EVENING });
    const colleagues = async (token: string) =>
      (
        (
          await http()
            .get('/api/v1/hr/roster/colleagues')
            .query({ date: monday })
            .set(bearer(token))
            .expect(200)
        ).body as { userId: number }[]
      ).map((row) => row.userId);

    // Led, but not on the roster: neither the leader nor HR sees them, and nobody types for them.
    expect(await listed(leaderToken)).not.toContain(fixed.id);
    expect(await listed(admin)).not.toContain(fixed.id);
    expect((await save(admin, [shift(monday)], 409)).body).toMatchObject({
      code: 'ROSTER_NOT_MEMBER',
    });
    const fixedToken = (await login(app, fixed)).accessToken;
    expect(await colleagues(annToken)).toEqual([ben.id]);
    expect(await colleagues(fixedToken)).toEqual([]);
    await swap(annToken, { peerUserId: fixed.id, onDate: monday }, 422);
    await swap(fixedToken, { peerUserId: ann.id, onDate: monday }, 422);

    // HR switches it on the card, not the leader.
    await setMember(leaderToken, fixed.id, true, 403);
    expect((await setMember(admin, fixed.id, true)).body).toMatchObject({ onRoster: true });
    expect(await listed(leaderToken)).toContain(fixed.id);
    expect(await colleagues(annToken)).toContain(fixed.id);
    const lastMonday = addDays(monday, -14);
    await save(leaderToken, [shift(lastMonday), shift(monday)]);
    expect((await daysOf(fixed.id))[0]).toMatchObject({ source: 'ROSTER', start: '16:00' });

    // Taken off: the shifts to come go, the ones worked stay readable in their own week.
    expect((await setMember(admin, fixed.id, false)).body).toMatchObject({ onRoster: false });
    expect(await listed(leaderToken)).not.toContain(fixed.id);
    const past = (await board(leaderToken, lastMonday, addDays(lastMonday, 6))).people.find(
      (person) => person.userId === fixed.id,
    );
    expect(past).toMatchObject({ editable: false });
    expect(past?.days[0]).toMatchObject({ source: 'ROSTER', start: '16:00' });
    const mine = (
      await http()
        .get('/api/v1/hr/roster/mine')
        .query({ from: monday, to: day(6) })
        .set(bearer(fixedToken))
        .expect(200)
    ).body as { canSwap: boolean; days: CellJson[] };
    expect(mine.canSwap).toBe(false);
    expect(mine.days.map((cell) => cell.source)).toEqual(Array(7).fill('COMPANY'));

    // A new employee may stand on it from the start; their card's form does not change it.
    const fresh = await staff('Fresh', sellerPosition, true);
    expect(await listed(admin)).toContain(fresh.id);
    await http()
      .put(`/api/v1/hr/staff/${fresh.id}`)
      .set(bearer(admin))
      .send({
        firstName: 'Fresh',
        lastName: 'Roster',
        phone: fresh.phone,
        employmentType: 'PERMANENT',
        onRoster: false,
      })
      .expect(422);
    expect(await listed(admin)).toContain(fresh.id);
  });

  it('takes the shifts of led people only and turns the days left empty into days off', async () => {
    const shift = (userId: number, date: string, hours = MORNING) => ({
      userId,
      date,
      kind: 'SHIFT',
      shift: hours,
    });
    await save(leaderToken, [shift(other.id, monday)], 403);
    await save(leaderToken, [shift(leader.id, monday)], 403);
    await save(annToken, [shift(ann.id, monday)], 403);
    // Half a request is not kept.
    await save(leaderToken, [shift(ann.id, monday), shift(other.id, monday)], 403);
    await save(leaderToken, [shift(ann.id, monday), shift(ann.id, monday)], 422);
    await save(leaderToken, [{ userId: ann.id, date: monday, kind: 'SHIFT', shift: null }], 422);
    await save(leaderToken, [{ ...shift(ann.id, monday), kind: 'OFF' }], 422);
    await save(
      leaderToken,
      [shift(ann.id, monday, { start: '16:00', end: '09:00', breakMinutes: 0 })],
      422,
    );
    await save(leaderToken, [shift(ann.id, addDays(today, -90))], 422);
    expect((await daysOf(ann.id)).every((cell) => cell.source === 'COMPANY')).toBe(true);

    await save(leaderToken, [shift(ann.id, day(0)), shift(ann.id, day(1), EVENING)]);
    expect(
      (await daysOf(ann.id)).map((cell) => [cell.source, cell.works, cell.start, cell.minutes]),
    ).toEqual([
      ['ROSTER', true, '09:00', 420],
      ['ROSTER', true, '16:00', 360],
      ...Array<unknown[]>(5).fill(['ROSTER', false, null, 0]),
    ]);
    // A week already typed is not filled again: only the named day changes.
    await save(leaderToken, [{ userId: ann.id, date: day(1), kind: 'CLEAR' }]);
    await save(leaderToken, [shift(ann.id, day(2))]);
    expect((await daysOf(ann.id)).map((cell) => cell.source)).toEqual([
      'ROSTER',
      'COMPANY',
      'ROSTER',
      'ROSTER',
      'ROSTER',
      'ROSTER',
      'ROSTER',
    ]);
    await save(leaderToken, [{ userId: ann.id, date: day(1), kind: 'OFF' }]);

    // The employee reads it; the attendance settings of the day follow it.
    const mine = (
      await http()
        .get('/api/v1/hr/roster/mine')
        .query({ from: monday, to: day(6) })
        .set(bearer(annToken))
        .expect(200)
    ).body as { canSwap: boolean; days: CellJson[] };
    expect(mine.canSwap).toBe(true);
    expect(mine.days.filter((cell) => cell.works).map((cell) => cell.date)).toEqual([
      day(0),
      day(2),
    ]);
    // Who typed what is kept.
    const { rows } = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM audit_log WHERE entity = 'hr_roster' AND entity_id = ${String(ann.id)}`,
    );
    expect(rows[0]?.n).toBe(4);
  });

  it('swaps two days once the colleague agrees and the leader approves', async () => {
    // Ann works Monday and Wednesday mornings, Ben the evening of Monday.
    await save(leaderToken, [{ userId: ben.id, date: day(0), kind: 'SHIFT', shift: EVENING }]);
    const colleagues = (token: string) =>
      http()
        .get('/api/v1/hr/roster/colleagues')
        .query({ date: day(0) })
        .set(bearer(token));
    expect(
      ((await colleagues(annToken).expect(200)).body as { userId: number }[]).map(
        (row) => row.userId,
      ),
    ).toEqual([ben.id]);
    expect((await colleagues(otherToken).expect(200)).body).toEqual([]);

    await swap(annToken, { peerUserId: other.id, onDate: day(0) }, 422);
    await swap(annToken, { peerUserId: ann.id, onDate: day(0) }, 422);
    await swap(annToken, { peerUserId: ben.id, onDate: addDays(today, -1) }, 422);
    // A day off cannot be given away, nor the same day exchanged.
    await swap(annToken, { peerUserId: ben.id, onDate: day(3) }, 422);

    const asked = (await swap(annToken, { peerUserId: ben.id, onDate: day(0), note: 'Эмнэлэг' }))
      .body as SwapJson;
    expect(asked).toMatchObject({ status: 'PENDING_PEER', mayCancel: true, mayAnswer: false });
    expect(asked.days).toMatchObject([
      { date: day(0), own: { start: '09:00' }, peer: { start: '16:00' } },
    ]);
    // One open swap for a day.
    const second = await swap(benToken, { peerUserId: ann.id, onDate: day(0) }, 409);
    expect((second.body as { code: string }).code).toBe('SHIFT_SWAP_OPEN');

    const status = async (token: string) =>
      (await http().get('/api/v1/hr/team/status').set(bearer(token)).expect(200)).body as object;
    expect(await status(benToken)).toMatchObject({ leader: false, swapsToAnswer: 1 });
    // Not before the colleague agrees, and not by just anyone.
    await act(leaderToken, asked.id, 'decision', { approve: true }, 409);
    await act(annToken, asked.id, 'answer', { agree: true }, 404);
    await act(otherToken, asked.id, 'answer', { agree: true }, 404);
    expect((await act(benToken, asked.id, 'answer', { agree: true })).body).toMatchObject({
      status: 'PENDING_MANAGER',
      mayAnswer: false,
    });
    expect(await status(leaderToken)).toMatchObject({ leader: true, swapsToDecide: 1 });
    await act(benToken, asked.id, 'decision', { approve: true }, 403);
    expect((await daysOf(ann.id))[0]?.start).toBe('09:00');
    await act(leaderToken, asked.id, 'decision', { approve: true });
    expect((await daysOf(ann.id))[0]?.start).toBe('16:00');
    expect((await daysOf(ben.id))[0]?.start).toBe('09:00');
    await act(leaderToken, asked.id, 'decision', { approve: false }, 409);
    await act(annToken, asked.id, 'cancel', {}, 409);

    // Repaid on another day: Ben takes Ann's Wednesday, Ann his Monday.
    const both = (await swap(annToken, { peerUserId: ben.id, onDate: day(2), peerDate: day(0) }))
      .body as SwapJson;
    await act(benToken, both.id, 'answer', { agree: true });
    await act(leaderToken, both.id, 'decision', { approve: true });
    const starts = async (userId: number) =>
      (await daysOf(userId)).slice(0, 3).map((cell) => cell.start);
    expect(await starts(ann.id)).toEqual(['09:00', null, null]);
    expect(await starts(ben.id)).toEqual(['16:00', null, '09:00']);

    // Refused by the colleague, and taken back by the one who asked.
    const refused = (await swap(annToken, { peerUserId: ben.id, onDate: day(0) })).body as SwapJson;
    expect((await act(benToken, refused.id, 'answer', { agree: false })).body).toMatchObject({
      status: 'REJECTED',
    });
    const taken = (await swap(annToken, { peerUserId: ben.id, onDate: day(0) })).body as SwapJson;
    await act(benToken, taken.id, 'cancel', {}, 404);
    await act(annToken, taken.id, 'cancel', {});
    const mine = (await http().get('/api/v1/hr/shift-swaps/mine').set(bearer(benToken)).expect(200))
      .body as SwapJson[];
    expect(mine.map((entry) => entry.status)).toEqual([
      'CANCELLED',
      'REJECTED',
      'APPROVED',
      'APPROVED',
    ]);
    await http().get('/api/v1/hr/shift-swaps').set(bearer(annToken)).expect(403);

    const asApp = await connectAs('app');
    try {
      expect(await sqlStateOf(asApp.query('DELETE FROM hr_shift_swaps'))).toBe('42501');
    } finally {
      await asApp.end();
    }
  });

  it('lets a leader decide the time requests of their people', async () => {
    const types = (await http().get('/api/v1/hr/request-types').set(bearer(admin)).expect(200))
      .body as RequestTypeJson[];
    const leave = types.find((type) => type.wholeDays && type.group === 'NOT_WORKED');
    if (!leave) throw new Error('no whole-day leave type');
    expect(leave.paid).toBe(true);
    const ask = async (token: string): Promise<number> =>
      (
        (
          await http()
            .post('/api/v1/hr/requests')
            .set(bearer(token))
            .set(idempotency())
            .send({ typeId: leave.id, fromDate: day(4), toDate: day(4) })
            .expect(201)
        ).body as { id: number }
      ).id;
    const annAsks = await ask(annToken);
    const otherAsks = await ask(otherToken);
    const decide = (token: string, id: number, expected: number) =>
      http()
        .post(`/api/v1/hr/requests/${id}/decision`)
        .set(bearer(token))
        .send({ approve: true })
        .expect(expected);
    const listed = (await http().get('/api/v1/hr/requests').set(bearer(leaderToken)).expect(200))
      .body as { id: number }[];
    expect(listed.map((row) => row.id)).toEqual([annAsks]);
    await http().get('/api/v1/hr/requests').set(bearer(annToken)).expect(403);
    await decide(leaderToken, otherAsks, 403);
    await decide(annToken, annAsks, 403);
    await decide(leaderToken, annAsks, 200);
    expect(
      (await http().get('/api/v1/hr/requests/pending-count').set(bearer(leaderToken)).expect(200))
        .body,
    ).toEqual({ pending: 0 });
  });

  it('takes the planned hours missed off the salary, from the day KPIs count', async () => {
    const MONTH = '2026-10';
    const at = (index: number) => `${MONTH}-${String(index).padStart(2, '0')}`;
    // Ann's month: eleven morning shifts, the other days off; Ben has no roster.
    const shifts = [1, 2, 3, 20, 21, 26, 27, 28, 29, 30, 31];
    await db.execute(sql`
      INSERT INTO hr_roster_days (user_id, date, starts_at, ends_at, updated_by)
      SELECT ${ann.id}, d::date,
             CASE WHEN extract(day FROM d)::int = ANY(${sql.raw(`ARRAY[${shifts.join(',')}]`)}) THEN '09:00' END,
             CASE WHEN extract(day FROM d)::int = ANY(${sql.raw(`ARRAY[${shifts.join(',')}]`)}) THEN '16:00' END,
             ${leader.id}
        FROM generate_series('2026-10-01'::date, '2026-10-31'::date, '1 day') AS d`);
    const punch = (date: string, time: string) =>
      http()
        .post('/api/v1/hr/attendance/events')
        .set(bearer(admin))
        .send({
          userId: ann.id,
          kind: 'IN',
          at: new Date(`${date}T${time}:00+08:00`).toISOString(),
          note: 'Тест',
        })
        .expect(201);
    // Within the ten minutes of grace, twenty minutes past them, and in time; absent on the 28th.
    await punch(at(26), '09:05');
    await punch(at(27), '09:30');
    await punch(at(31), '08:55');
    const types = (await http().get('/api/v1/hr/request-types').set(bearer(admin)).expect(200))
      .body as RequestTypeJson[];
    const paid = types.find((type) => type.wholeDays && type.group === 'NOT_WORKED');
    if (!paid) throw new Error('no whole-day leave type');
    const unpaid = (
      await http()
        .post('/api/v1/hr/request-types')
        .set(bearer(admin))
        .send({
          name: 'Цалингүй чөлөө (тест)',
          group: 'NOT_WORKED',
          color: paid.color,
          wholeDays: true,
          paid: false,
          active: true,
          sort: 90,
        })
        .expect(201)
    ).body as RequestTypeJson;
    expect(unpaid.paid).toBe(false);
    for (const [typeId, date] of [
      [paid.id, at(29)],
      [unpaid.id, at(30)],
    ] as const) {
      const asked = await http()
        .post('/api/v1/hr/requests')
        .set(bearer(admin))
        .set(idempotency())
        .send({ userId: ann.id, typeId, fromDate: date, toDate: date })
        .expect(201);
      const { id, status } = asked.body as { id: number; status: string };
      if (status === 'PENDING') {
        await http()
          .post(`/api/v1/hr/requests/${id}/decision`)
          .set(bearer(admin))
          .send({ approve: true })
          .expect(200);
      }
    }
    await http()
      .put('/api/v1/payroll/kpi-settings')
      .set(bearer(admin))
      .send({ kpiFrom: at(26) })
      .expect(200);
    await db.execute(
      sql`INSERT INTO payroll_salaries (user_id, effective_month, base_salary, kpi_amount)
          VALUES (${ann.id}, ${MONTH}, 100000, 0), (${ben.id}, ${MONTH}, 100000, 0)`,
    );
    const setCutting = async (deductAttendance: boolean | undefined) =>
      (
        await http()
          .put(`/api/v1/payroll/positions/${sellerPosition}`)
          .set(bearer(admin))
          .send({
            baseSalary: '100000',
            ...(deductAttendance === undefined ? {} : { deductAttendance }),
            items: [],
          })
          .expect(200)
      ).body as { deductAttendance: boolean };
    expect((await setCutting(undefined)).deductAttendance).toBe(false);

    let run = (
      await http()
        .post('/api/v1/payroll/runs')
        .set(bearer(admin))
        .set(idempotency())
        .send({ month: MONTH })
        .expect(201)
    ).body as RunJson;
    const lineOf = (userId: number) => {
      const line = run.lines.find((entry) => entry.userId === userId);
      if (!line) throw new Error(`no line ${userId}`);
      return line;
    };
    expect(lineOf(ann.id)).toMatchObject({
      attendanceCut: '0.00',
      attendanceBasis: null,
      gross: '100000.00',
    });

    expect((await setCutting(true)).deductAttendance).toBe(true);
    // Saved again by a page that does not know the switch, it stays on.
    expect((await setCutting(undefined)).deductAttendance).toBe(true);
    run = (
      await http()
        .post(`/api/v1/payroll/runs/${run.id}/recompute`)
        .set(bearer(admin))
        .send({ refreshTerms: true })
        .expect(200)
    ).body as RunJson;
    // Eleven shifts of 7 hours: 100,000 ÷ 4,620 minutes, each day in whole MNT (433 + 9,091 × 2).
    expect(lineOf(ann.id)).toMatchObject({
      attendanceCut: '18615.00',
      gross: '81385.00',
      attendanceBasis: {
        from: at(26),
        to: at(31),
        monthMinutes: 4620,
        missedMinutes: 860,
        days: [
          { date: at(27), minutes: 20, kind: 'LATE' },
          { date: at(28), minutes: 420, kind: 'ABSENT' },
          { date: at(30), minutes: 420, kind: 'UNPAID' },
        ],
        unplannedDays: 0,
      },
    });
    // Nobody gave Ben a shift: nothing is taken off, the run says how many days had none.
    expect(lineOf(ben.id)).toMatchObject({ attendanceCut: '0.00', gross: '100000.00' });
    expect(lineOf(ben.id).attendanceBasis?.missedMinutes).toBe(0);
    expect(lineOf(ben.id).attendanceBasis?.unplannedDays).toBeGreaterThan(0);
  });
});
