import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { facilityWeekOf } from '@tugeel/shared';
import { addDays, businessDate, daysInMonth } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { EquipmentService } from '../../src/modules/facility';
import { connectAs, createHttpApp } from '../harness/apps';
import { idempotency } from '../harness/catalog';
import { bearer, customRoleUser, login, type SeededUser, seedUser } from '../harness/identity';

interface ItemJson {
  id: number;
  name: string;
  active: boolean;
}
interface CheckJson {
  id: number;
  weekDate: string;
  userId: number;
  status: string;
  decidedByName: string | null;
  decisionNote: string | null;
  faulty: number;
  answers: { itemId: number; state: string; note: string | null; photoId: number | null }[];
}
interface MineJson {
  weekDate: string;
  items: ItemJson[];
  open: { weekDate: string; check: CheckJson | null } | null;
  checks: CheckJson[];
}
interface MonthJson {
  month: string;
  weeks: { weekDate: string; weekFrom: string }[];
  people: { id: number }[];
  checks: CheckJson[];
}
interface StatusJson {
  equipmentDue: boolean;
  equipmentToDecide: number;
}
interface Answer {
  itemId: number;
  state: string;
  note?: string;
  photoId?: number;
}

describe('«Тоног төхөөрөмжийн шалгалт»: once a week, confirmed by the organiser (ADR-0393)', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let operator: SeededUser;
  let token: string;
  let colleague: string;
  let organiser: string;
  let outsider: string;
  let items: ItemJson[];
  const http = () => request(app.getHttpServer());
  const base = '/api/v1/facility/equipment';
  const today = businessDate();
  const week = facilityWeekOf(today);

  const mine = async (who = token) =>
    (await http().get(`${base}/mine`).set(bearer(who)).expect(200)).body as MineJson;
  const status = async (who: string) =>
    (await http().get('/api/v1/facility/status').set(bearer(who)).expect(200)).body as StatusJson;
  const month = async (of = week.slice(0, 7)) =>
    (await http().get(`${base}?month=${of}`).set(bearer(organiser)).expect(200)).body as MonthJson;
  const send = (answers: Answer[], who = token, weekDate = week) =>
    http().put(`${base}/mine/${weekDate}`).set(bearer(who)).send({ answers });
  const decide = (id: number, body: object, who = organiser) =>
    http().put(`${base}/checks/${id}/decision`).set(bearer(who)).send(body);
  const allFine = (): Answer[] => items.map((item) => ({ itemId: item.id, state: 'OK' }));
  const photo = async (kind: string, takenBy: number): Promise<number> => {
    const file = await sql.query<{ id: number }>(
      `INSERT INTO files (key, kind, content_type, size_bytes, sha256, status, uploaded_at)
       VALUES ($1, 'facility.cleaning_photo', 'image/webp', 10, $2, 'READY', now())
       RETURNING id::int AS id`,
      [`${randomUUID()}.webp`, 'a'.repeat(64)],
    );
    const row = await sql.query<{ id: number }>(
      `INSERT INTO facility_photos (check_date, kind, file_id, taken_at, taken_by)
       VALUES ($1, $2, $3, now(), $4) RETURNING id::int AS id`,
      [today, kind, file.rows[0]!.id, takenBy],
    );
    return row.rows[0]!.id;
  };

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    const signIn = async (user: SeededUser) => (await login(app, user)).accessToken;
    const admin = await signIn(await seedUser(app, { roles: ['ADMIN'] }));
    operator = await seedUser(app, { roles: ['CCTV_OPERATOR'] });
    token = await signIn(operator);
    colleague = await signIn(await seedUser(app, { roles: ['CCTV_OPERATOR'] }));
    outsider = await signIn(await seedUser(app, { roles: ['DRIVER'] }));
    organiser = await customRoleUser(app, admin, [
      'facility.checks.record',
      'facility.equipment.check',
    ]);
    for (const [index, name] of ['Гэрэл цахилгаан', 'Камер', 'Принтер'].entries()) {
      await http()
        .post(`${base}/items`)
        .set(bearer(organiser))
        .set(idempotency())
        .send({ name, sortOrder: index + 1, active: true })
        .expect(201);
    }
    items = (await mine()).items;
  });
  afterAll(async () => {
    await sql.end();
    await app.close();
  });

  it('is the camera operator’s sheet and the organiser’s decision, nobody else’s', async () => {
    expect(items.map((item) => item.name)).toEqual(['Гэрэл цахилгаан', 'Камер', 'Принтер']);
    await http().get(`${base}/mine`).set(bearer(outsider)).expect(403);
    await http().get(`${base}/items`).set(bearer(outsider)).expect(403);
    await http()
      .get(`${base}?month=${week.slice(0, 7)}`)
      .set(bearer(token))
      .expect(403);
    await http()
      .post(`${base}/items`)
      .set(bearer(token))
      .set(idempotency())
      .send({ name: 'Өөр', sortOrder: 9, active: true })
      .expect(403);
    expect(await status(outsider)).toMatchObject({ equipmentDue: false, equipmentToDecide: 0 });
  });

  it('answers every piece, a faulty one with what is wrong and a photo of one’s own', async () => {
    expect(await mine()).toMatchObject({ weekDate: week, open: { weekDate: week, check: null } });
    expect((await status(token)).equipmentDue).toBe(true);

    await send(allFine().slice(1)).expect(422);
    await send([...allFine(), { itemId: items[0]!.id, state: 'OK' }]).expect(422);
    await send([{ itemId: items[0]!.id, state: 'FAULTY' }, ...allFine().slice(1)]).expect(422);
    await send(allFine(), token, addDays(week, -7)).expect(422);
    await send(allFine(), token, addDays(week, 7)).expect(422);
    await send(allFine(), token, addDays(week, -1)).expect(422);
    const broken = (photoId: number): Answer[] => [
      { itemId: items[0]!.id, state: 'FAULTY', note: 'Гурван чийдэн асахгүй', photoId },
      ...allFine().slice(1),
    ];
    const another = await photo('EQUIPMENT', (await seedUser(app)).id);
    await send(broken(another)).expect(422);
    await send(broken(await photo('REVIEW', operator.id))).expect(422);

    const own = await photo('EQUIPMENT', operator.id);
    const sent = (await send(broken(own)).expect(200)).body as CheckJson;
    expect(sent).toMatchObject({ status: 'SENT', faulty: 1, userId: operator.id });
    expect(sent.answers[0]).toMatchObject({ note: 'Гурван чийдэн асахгүй', photoId: own });
    expect((await status(token)).equipmentDue).toBe(false);
    expect((await status(organiser)).equipmentToDecide).toBe(1);

    // Sent again before the decision, it is still one check, and its photo may stay.
    const again = (await send(broken(own)).expect(200)).body as CheckJson;
    expect(again.id).toBe(sent.id);
    // A photo of equipment is not a day's photo to rate.
    const day = await http()
      .get(`/api/v1/facility/day?date=${today}`)
      .set(bearer(organiser))
      .expect(200);
    expect((day.body as { photos: unknown[] }).photos).toEqual([]);
  });

  it('is sent back with a reason, done again, and confirmed once', async () => {
    const [check] = (await month()).checks;
    expect((await month()).people.map((person) => person.id)).toContain(operator.id);
    // Without a month it is the running week's, so a phone need not know the date.
    const current = await http().get(base).set(bearer(organiser)).expect(200);
    expect((current.body as MonthJson).month).toBe(week.slice(0, 7));
    await decide(check!.id, { status: 'RETURNED' }).expect(422);
    await decide(check!.id, { status: 'CONFIRMED' }, token).expect(403);
    const returned = (
      await decide(check!.id, { status: 'RETURNED', note: 'Хөргөгч үзээгүй' }).expect(200)
    ).body as CheckJson;
    expect(returned).toMatchObject({ status: 'RETURNED', decisionNote: 'Хөргөгч үзээгүй' });
    expect((await status(token)).equipmentDue).toBe(true);
    expect((await mine()).open?.check?.decisionNote).toBe('Хөргөгч үзээгүй');

    await send(allFine()).expect(200);
    const confirmed = (await decide(check!.id, { status: 'CONFIRMED' }).expect(200))
      .body as CheckJson;
    expect(confirmed).toMatchObject({ status: 'CONFIRMED', faulty: 0, decisionNote: null });
    expect(confirmed.decidedByName).toBeTruthy();
    expect((await mine()).open).toBeNull();
    await send(allFine()).expect(409);
    const audited = await sql.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE entity = 'facility_equipment_checks' AND entity_id = $1
       ORDER BY id`,
      [String(check!.id)],
    );
    expect(audited.rows.map((row) => row.action)).toEqual([
      'CREATE',
      'UPDATE',
      'RETURN',
      'UPDATE',
      'CONFIRM',
    ]);
  });

  it('never lets the organiser confirm a check of their own', async () => {
    const own = (await send(allFine(), organiser).expect(200)).body as CheckJson;
    expect((await status(organiser)).equipmentToDecide).toBe(0);
    await decide(own.id, { status: 'CONFIRMED' }).expect(403);
  });

  it('lets a check sent back last week be done again, and no other past week', async () => {
    const last = addDays(week, -7);
    const user = await seedUser(app, { roles: ['CCTV_OPERATOR'] });
    const who = (await login(app, user)).accessToken;
    await send(allFine(), who, last).expect(422);
    await sql.query(
      `INSERT INTO facility_equipment_checks (week_date, user_id, status, decided_at, decided_by,
                                              decision_note)
       SELECT $1, $2, 'RETURNED', now(), $3, 'Дахин'`,
      [last, user.id, operator.id],
    );
    expect((await mine(who)).open?.weekDate).toBe(last);
    await send(allFine(), who, last).expect(200);
    expect((await mine(who)).open?.weekDate).toBe(week);
  });

  it('gives a month the weeks its Saturdays close, and the KPI their state', async () => {
    const of = week.slice(0, 7);
    const { weeks } = await month(of);
    for (const one of weeks) {
      expect(one.weekDate.slice(0, 7)).toBe(of);
      expect(facilityWeekOf(one.weekFrom)).toBe(one.weekDate);
    }
    const states = await app
      .get(EquipmentService)
      .weeks({ from: `${of}-01`, to: `${of}-${daysInMonth(of)}` });
    expect(states).toContainEqual({ userId: operator.id, weekDate: week, status: 'CONFIRMED' });
  });

  it('leaves out the weeks that ended before there was anything to check', async () => {
    // The list was made today (the migration ran), so a month gone by asks nobody for a sheet. The
    // month before last week's Saturday: last week has the check sent back above, whatever the day.
    const before = addDays(`${addDays(week, -7).slice(0, 7)}-01`, -20).slice(0, 7);
    expect((await month(before)).weeks).toEqual([]);
    await sql.query(
      `UPDATE facility_equipment_items SET created_at = created_at - interval '70 days'`,
    );
    expect((await month(before)).weeks.length).toBeGreaterThanOrEqual(4);
  });

  it('asks only for the pieces still on the list', async () => {
    const item = items[2]!;
    await http()
      .put(`${base}/items/${item.id}`)
      .set(bearer(organiser))
      .send({ name: item.name, sortOrder: 3, active: false })
      .expect(200);
    await send(allFine(), colleague).expect(404);
    await send(allFine().slice(0, 2), colleague).expect(200);
    const all = await http().get(`${base}/items?includeArchived=true`).set(bearer(organiser));
    expect((all.body as ItemJson[]).map((one) => one.active)).toEqual([true, true, false]);
  });
});
