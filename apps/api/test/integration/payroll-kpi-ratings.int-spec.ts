import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import sharp from 'sharp';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { connectAs, createHttpApp, sqlStateOf } from '../harness/apps';
import { idempotency } from '../harness/catalog';
import {
  bearer,
  customRoleUser,
  login,
  seedUser,
  type SeededUser,
  uniquePhone,
} from '../harness/identity';

interface RatingJson {
  id: number;
  userId: number;
  itemKey: string;
  date: string;
  outcome: string;
  comment: string | null;
  ratedByName: string | null;
  photos: { id: number; url: string | null }[];
  history: { outcome: string; comment: string | null; byName: string | null }[];
}
interface EntryJson {
  userId: number;
  itemKey: string;
  itemName: string;
  frequency: string;
  evaluatorUserId: number | null;
  date: string;
  from: string;
  worked: boolean;
  due: boolean;
  rating: RatingJson | null;
}
interface MonthJson {
  month: string;
  kpiFrom: string | null;
  closed: boolean;
  pending: number;
  entries: EntryJson[];
}
interface ItemJson {
  id: number;
  key: string;
  name: string;
  scorePercent: string | null;
  earned: string;
  basis: Record<string, unknown> | null;
}
interface RunJson {
  id: number;
  status: string;
  lines: { userId: number; items: ItemJson[]; unscoredCount: number; kpiTotal: string }[];
}

/**
 * «KPI-ийн үнэлгээ» (ADR-0385): the evaluator a KPI item names rates its period, the employee reads
 * the rating, and the month's payroll takes the average over the days KPI results are counted for.
 */
describe('payroll: ratings of KPI items', () => {
  let app: NestExpressApplication;
  let db: Db;
  let admin: string;
  let office: string;
  let scorer: string;
  let boss: SeededUser;
  let bossToken: string;
  let floor: SeededUser;
  let floorToken: string;
  let seller: SeededUser;
  let sellerToken: string;
  let away: SeededUser;
  let positionId: number;
  let organiserPositionId: number;
  let clean: string;
  let orders: string;
  let plan: string;
  const http = () => request(app.getHttpServer());
  const api = (path: string) => `/api/v1/payroll${path}`;
  // October 2026: counted from Friday the 23rd, so 22 of its 31 days are full. Its Saturdays after
  // that are the 24th and the 31st.
  const MONTH = '2026-10';
  const START = '2026-10-23';

  const mine = async (token: string, month = MONTH): Promise<MonthJson> =>
    (await http().get(api('/ratings/mine')).query({ month }).set(bearer(token)).expect(200))
      .body as MonthJson;
  const rate = (token: string, ratings: Record<string, unknown>[], expected = 200) =>
    http().put(api('/ratings')).set(bearer(token)).send({ ratings }).expect(expected);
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
  const photo = async (token: string): Promise<number> => {
    const body = await sharp({
      create: { width: 640, height: 480, channels: 3, background: '#7a8b99' },
    })
      .jpeg()
      .toBuffer();
    const issued = (
      await http()
        .post('/api/v1/files/presign')
        .set(bearer(token))
        .send({ kind: 'payroll.rating_upload', contentType: 'image/jpeg', sizeBytes: body.length })
        .expect(201)
    ).body as { fileId: number; uploadUrl: string };
    await http().put(issued.uploadUrl).set('Content-Type', 'image/jpeg').send(body).expect(204);
    return (
      (
        await http()
          .post(api('/ratings/photos'))
          .set(bearer(token))
          .set(idempotency())
          .send({ fileId: issued.fileId })
          .expect(201)
      ).body as { id: number }
    ).id;
  };
  const getRun = async (id: number): Promise<RunJson> =>
    (
      await http()
        .get(api(`/runs/${id}`))
        .set(bearer(admin))
        .expect(200)
    ).body as RunJson;
  const refresh = async (id: number): Promise<RunJson> =>
    (
      await http()
        .post(api(`/runs/${id}/recompute`))
        .set(bearer(admin))
        .send({ refreshTerms: true })
        .expect(200)
    ).body as RunJson;
  const itemOf = (run: RunJson, userId: number, key: string): ItemJson => {
    const item = run.lines
      .find((line) => line.userId === userId)
      ?.items.find((entry) => entry.key === key);
    if (!item) throw new Error(`no item ${key} for ${userId}`);
    return item;
  };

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
  const staff = async (firstName: string, toPosition: number): Promise<SeededUser> => {
    const phone = uniquePhone();
    const password = 'Rating-2026';
    const body = (
      await http()
        .post('/api/v1/hr/staff')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          firstName,
          lastName: 'Kpi',
          phone,
          positionId: toPosition,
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
    return { id: body.userId, username: phone, phone, password };
  };

  beforeAll(async () => {
    app = await createHttpApp();
    db = app.get<Db>(DB);
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    office = (await login(app, await seedUser(app, { roles: ['OFFICE'] }))).accessToken;
    scorer = await customRoleUser(app, admin, ['hr.payroll.score']);
    const stamp = Date.now().toString(36);
    const officePosition = await position(`Оффис ${stamp}`);
    organiserPositionId = await position(`Зохион байгуулагч ${stamp}`);
    positionId = await position(`Худалдагч ${stamp}`);
    boss = await staff('Boss', officePosition);
    floor = await staff('Floor', organiserPositionId);
    seller = await staff('Seller', positionId);
    away = await staff('Away', positionId);
    bossToken = (await login(app, boss)).accessToken;
    floorToken = (await login(app, floor)).accessToken;
    sellerToken = (await login(app, seller)).accessToken;
    for (const user of [seller, away]) {
      await http()
        .put(`/api/v1/hr/staff/${user.id}/manager`)
        .set(bearer(admin))
        .send({ managerUserId: boss.id })
        .expect(200);
    }
    const saved = (
      await http()
        .put(api(`/positions/${positionId}`))
        .set(bearer(admin))
        .send({
          baseSalary: '10000',
          items: [
            ['Цэвэр байдал', 'MANUAL', 'USER', floor.id, 'DAILY'],
            ['Үүрэг даалгавар', 'MANUAL', 'MANAGER', null, 'WEEKLY'],
            ['Төлөвлөгөө', 'STOCK_ORDERING', 'AUTO', null, 'MONTHLY'],
          ].map(([name, source, evaluatorKind, evaluatorUserId, frequency]) => ({
            name,
            source,
            amount: '3100',
            thresholdPercent: '0',
            evaluatorKind,
            evaluatorUserId,
            frequency,
          })),
        })
        .expect(200)
    ).body as { items: { key: string }[] };
    [clean, orders, plan] = saved.items.map((item) => item.key) as [string, string, string];
    await db.execute(
      sql`INSERT INTO payroll_salaries (user_id, effective_month, base_salary, kpi_amount)
          VALUES (${seller.id}, ${MONTH}, 10000, 9300), (${away.id}, ${MONTH}, 10000, 9300)`,
    );
    for (const date of ['2026-10-23', '2026-10-24', '2026-10-26']) await punch(seller.id, date);
  });
  afterAll(async () => {
    await app.close();
  });

  it('keeps the day KPI results are counted from, under the payroll rights', async () => {
    const settings = () => http().get(api('/kpi-settings'));
    expect((await settings().set(bearer(admin)).expect(200)).body).toEqual({ kpiFrom: null });
    await settings().set(bearer(office)).expect(403);
    const put = (token: string, kpiFrom: unknown) =>
      http().put(api('/kpi-settings')).set(bearer(token)).send({ kpiFrom });
    await put(office, START).expect(403);
    await put(admin, '2026-10-32').expect(422);
    await put(admin, undefined).expect(422);
    expect((await put(admin, START).expect(200)).body).toEqual({ kpiFrom: START });
    // The payroll settings are saved without it and leave it alone.
    const rates = (await http().get(api('/settings')).set(bearer(admin)).expect(200))
      .body as object;
    await http().put(api('/settings')).set(bearer(admin)).send(rates).expect(200);
    expect((await settings().set(bearer(admin)).expect(200)).body).toEqual({ kpiFrom: START });
  });

  it('shows an evaluator the periods of their own items, due only where the person worked', async () => {
    const floorView = await mine(floorToken);
    expect(floorView).toMatchObject({ month: MONTH, kpiFrom: START, closed: false, pending: 3 });
    // Two sellers, nine counted days each; nothing before the start.
    expect(floorView.entries).toHaveLength(18);
    expect(floorView.entries.every((entry) => entry.itemKey === clean)).toBe(true);
    expect(floorView.entries.every((entry) => entry.date >= START)).toBe(true);
    expect(
      floorView.entries.filter((entry) => entry.due).map((entry) => [entry.userId, entry.date]),
    ).toEqual([
      [seller.id, '2026-10-26'],
      [seller.id, '2026-10-24'],
      [seller.id, '2026-10-23'],
    ]);

    const bossView = await mine(bossToken);
    expect(
      bossView.entries
        .filter((entry) => entry.userId === seller.id)
        .map((entry) => [entry.from, entry.date, entry.due]),
    ).toEqual([
      ['2026-10-25', '2026-10-31', true],
      ['2026-10-18', '2026-10-24', true],
    ]);
    expect(bossView.entries.every((entry) => entry.evaluatorUserId === boss.id)).toBe(true);

    // The seller rates nobody; the scorers see every rating, a plain office user does not.
    expect((await mine(sellerToken)).entries).toEqual([]);
    expect(
      (await http().get(api('/ratings/status')).set(bearer(sellerToken)).expect(200)).body,
    ).toEqual({ evaluator: false, pending: 0 });
    expect(
      (
        (await http().get(api('/ratings/status')).set(bearer(bossToken)).expect(200)).body as {
          evaluator: boolean;
        }
      ).evaluator,
    ).toBe(true);
    const all = (
      await http().get(api('/ratings')).query({ month: MONTH }).set(bearer(scorer)).expect(200)
    ).body as MonthJson;
    expect(all.entries).toHaveLength(22);
    await http().get(api('/ratings')).query({ month: MONTH }).set(bearer(office)).expect(403);
    await http().get(api('/ratings')).query({ month: MONTH }).set(bearer(bossToken)).expect(403);
    await http()
      .get(api('/ratings/mine'))
      .query({ month: '10' })
      .set(bearer(boss.username))
      .expect(401);
  });

  it('takes a rating from its evaluator or HR only, with a reason for a poor one', async () => {
    const good = { userId: seller.id, itemKey: clean, date: '2026-10-23', outcome: 'GOOD' };
    await rate(bossToken, [good], 403);
    await rate(sellerToken, [good], 403);
    await rate(scorer, [good], 403);
    for (const bad of [
      { ...good, outcome: 'POOR' },
      { ...good, outcome: 'FAIR', comment: '   ' },
      { ...good, outcome: 'BEST' },
      { ...good, date: '2026-10-22' },
      { ...good, date: '2099-01-01' },
      { ...good, itemKey: plan },
      { ...good, userId: boss.id },
      { ...good, comment: 'x'.repeat(501) },
      { ...good, photoIds: [999999999] },
    ]) {
      await rate(floorToken, [bad], 422);
    }
    await rate(floorToken, [good, good], 422);
    await rate(floorToken, [], 422);
    // Nothing is kept of a refused request, not even its good half.
    await rate(floorToken, [good, { ...good, date: '2026-10-24', outcome: 'POOR' }], 422);
    expect((await mine(floorToken)).pending).toBe(3);

    const saved = (
      await rate(floorToken, [
        good,
        { ...good, date: '2026-10-24', outcome: 'POOR', comment: 'Тавиур бохир' },
      ])
    ).body as RatingJson[];
    expect(saved.map((entry) => entry.outcome)).toEqual(['GOOD', 'POOR']);
    expect((await mine(floorToken)).pending).toBe(1);
  });

  it('keeps photos on a rating and its earlier state when it is changed', async () => {
    const one = await photo(floorToken);
    const base = { userId: seller.id, itemKey: clean, date: '2026-10-24' };
    // Another evaluator's photo is not theirs to use.
    await rate(bossToken, [{ ...base, itemKey: orders, outcome: 'GOOD', photoIds: [one] }], 422);
    const changed = (
      await rate(floorToken, [
        { ...base, outcome: 'FAIR', comment: 'Засаад дууссан', photoIds: [one] },
      ])
    ).body as RatingJson[];
    expect(changed[0]).toMatchObject({
      outcome: 'FAIR',
      comment: 'Засаад дууссан',
      history: [{ outcome: 'POOR', comment: 'Тавиур бохир' }],
    });
    expect(changed[0]?.photos).toHaveLength(1);
    expect(changed[0]?.photos[0]?.url).toEqual(expect.stringContaining('/'));
    // The same again changes nothing.
    const again = (
      await rate(floorToken, [{ ...base, outcome: 'FAIR', comment: 'Засаад дууссан' }])
    ).body as RatingJson[];
    expect(again[0]?.history).toHaveLength(1);

    // The seller reads their own ratings, with the reason and the photo.
    const received = (
      await http()
        .get(api('/me/ratings'))
        .query({ month: MONTH })
        .set(bearer(sellerToken))
        .expect(200)
    ).body as EntryJson[];
    expect(received.map((entry) => [entry.date, entry.rating?.outcome])).toEqual([
      ['2026-10-24', 'FAIR'],
      ['2026-10-23', 'GOOD'],
    ]);
    expect(received[0]?.rating?.photos).toHaveLength(1);

    const asApp = await connectAs('app');
    try {
      for (const table of ['payroll_kpi_ratings', 'payroll_kpi_rating_photos']) {
        expect(await sqlStateOf(asApp.query(`DELETE FROM ${table}`))).toBe('42501');
      }
      expect(
        await sqlStateOf(
          asApp.query(
            `INSERT INTO payroll_kpi_ratings
               (user_id, position_id, item_key, item_name, frequency, period_date, outcome, rated_by)
             VALUES ($1, $2, 'x', 'x', 'DAILY', '2026-10-25', 'GOOD', $1)`,
            [seller.id, positionId],
          ),
        ),
      ).toBe('23514');
    } finally {
      await asApp.end();
    }
  });

  it('pays the month by the ratings’ average over the counted days', async () => {
    let run = (
      await http()
        .post(api('/runs'))
        .set(bearer(admin))
        .set(idempotency())
        .send({ month: MONTH })
        .expect(201)
    ).body as RunJson;
    // Good and fair = 75 % over 9 of 31 days: (22 × 100 + 9 × 75) ÷ 31.
    const cleaned = itemOf(run, seller.id, clean);
    expect(cleaned).toMatchObject({ scorePercent: '92.74', earned: '2874.94' });
    expect(cleaned.basis).toMatchObject({
      kind: 'RATINGS',
      from: START,
      fullDays: 22,
      monthDays: 31,
      good: 1,
      fair: 1,
      missing: 1,
      measuredPercent: '75',
    });
    // Nobody rated the weeks yet, and one who never punched in is not 0 by itself.
    expect(itemOf(run, seller.id, orders)).toMatchObject({ scorePercent: null, earned: '0.00' });
    expect(itemOf(run, away.id, clean)).toMatchObject({ scorePercent: null });
    // A measure Bto does not compute yet is typed by hand, as before.
    expect(itemOf(run, seller.id, plan).scorePercent).toBeNull();
    const lineOf = (userId: number) => run.lines.find((line) => line.userId === userId);
    // The day still waiting, the weeks, the plan.
    expect(lineOf(seller.id)?.unscoredCount).toBe(3);

    // The scorers' sheet asks only for what nobody rates by period.
    const sheet = (
      await http()
        .get(api(`/scoring/runs/${run.id}`))
        .set(bearer(scorer))
        .expect(200)
    ).body as { lines: { userId: number; items: { itemId: number; name: string }[] }[] };
    expect(sheet.lines.find((line) => line.userId === seller.id)?.items).toEqual([
      expect.objectContaining({ name: 'Төлөвлөгөө' }),
    ]);

    // Ratings arrive: the last day, both weeks, and the seller was away one of them.
    await rate(floorToken, [
      { userId: seller.id, itemKey: clean, date: '2026-10-26', outcome: 'GOOD' },
    ]);
    await rate(bossToken, [
      { userId: seller.id, itemKey: orders, date: '2026-10-24', outcome: 'NOT_WORKED' },
      { userId: seller.id, itemKey: orders, date: '2026-10-31', outcome: 'GOOD' },
      { userId: away.id, itemKey: orders, date: '2026-10-31', outcome: 'NOT_WORKED' },
    ]);
    // The open run takes them by itself.
    run = await getRun(run.id);
    // Said to be away: worth only the days before the start.
    expect(itemOf(run, away.id, orders).scorePercent).toBe('70.97');
    expect(itemOf(run, seller.id, clean).scorePercent).toBe('95.16');
    expect(itemOf(run, seller.id, orders)).toMatchObject({
      scorePercent: '100',
      earned: '3100.00',
    });
    expect(lineOf(seller.id)?.unscoredCount).toBe(1);

    // A hand-typed score over the ratings says why, wins, and can be taken back.
    const cleanId = itemOf(run, seller.id, clean).id;
    const score = (scorePercent: string | null, note: string | null, expected = 200) =>
      http()
        .put(api(`/scoring/runs/${run.id}/scores`))
        .set(bearer(admin))
        .send({ scores: [{ itemId: cleanId, scorePercent, note }] })
        .expect(expected);
    await score('100', null, 422);
    await score('100', 'Засвар хийсэн');
    run = await refresh(run.id);
    expect(itemOf(run, seller.id, clean)).toMatchObject({
      scorePercent: '100',
      earned: '3100.00',
    });
    expect(itemOf(run, seller.id, clean).basis).toMatchObject({ measuredPercent: '83.33' });
    await score(null, null);
    expect(itemOf(await getRun(run.id), seller.id, clean).scorePercent).toBe('95.16');

    // Scored by hand, the run goes on; once it is approved its ratings stay as they are.
    await http()
      .put(api(`/scoring/runs/${run.id}/scores`))
      .set(bearer(admin))
      .send({
        scores: [seller.id, away.id].map((userId) => ({
          itemId: itemOf(run, userId, plan).id,
          scorePercent: '100',
          note: null,
        })),
      })
      .expect(200);
    await db.execute(sql`UPDATE payroll_runs SET status = 'APPROVED', approved_at = now(), approved_by = ${boss.id}
           WHERE id = ${run.id}`);
    expect(await mine(floorToken)).toMatchObject({ closed: true, pending: 0 });
    await rate(
      floorToken,
      [{ userId: seller.id, itemKey: clean, date: '2026-10-26', outcome: 'POOR', comment: 'x' }],
      409,
    );
  });

  it('lets HR rate in the evaluator’s place, but nobody rate themselves', async () => {
    // The organiser's own position names them as its evaluator: HR rates them.
    const own = (
      await http()
        .put(api(`/positions/${organiserPositionId}`))
        .set(bearer(admin))
        .send({
          baseSalary: '10000',
          items: [
            {
              name: 'Өөрийгөө',
              source: 'MANUAL',
              amount: '1000',
              thresholdPercent: '0',
              evaluatorKind: 'USER',
              evaluatorUserId: floor.id,
              frequency: 'DAILY',
            },
          ],
        })
        .expect(200)
    ).body as { items: { key: string }[] };
    const month = '2026-11';
    const entries = (await mine(floorToken, month)).entries;
    expect(entries.filter((entry) => entry.userId === floor.id)).toEqual([]);
    const input = {
      userId: floor.id,
      itemKey: own.items[0]?.key,
      date: '2026-11-03',
      outcome: 'GOOD',
    };
    await rate(floorToken, [input], 403);
    await rate(admin, [input]);
  });
});
