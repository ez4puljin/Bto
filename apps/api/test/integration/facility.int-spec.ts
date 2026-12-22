import type { NestExpressApplication } from '@nestjs/platform-express';
import { addDays, businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import sharp from 'sharp';
import request from 'supertest';
import { FacilityService } from '../../src/modules/facility/services/facility.service';
import { connectAs, createHttpApp } from '../harness/apps';
import { idempotency } from '../harness/catalog';
import { bearer, customRoleUser, login, seedUser } from '../harness/identity';

interface PointJson {
  id: number;
  kind: string;
  name: string;
  active: boolean;
  reading: { value: string; outOfRange: boolean; note: string | null } | null;
}
interface PhotoJson {
  id: number;
  kind: string;
  takenById: number;
  checkDate: string;
  taskName: string;
  url: string | null;
  takenAt: string;
  takenByName: string;
  clockSkewed: boolean;
  rating: string | null;
  ratingNote: string | null;
  rateable: boolean;
}
interface DayJson {
  date: string;
  editable: boolean;
  points: PointJson[];
  tasks: { id: number; name: string; photoCount: number }[];
  photos: PhotoJson[];
  missingReadings: number;
  outOfRange: number;
  unratedPhotos: number;
  tasksWithoutPhoto: number;
}
interface StatusJson {
  missingReadings: number;
  readingsTotal: number;
  unratedPhotos: number;
  tasksWithoutPhoto: number;
  myPhotosToday: number;
}

describe('«Орчны хяналт»: readings, stamped cleaning photos and ratings (ADR-0271)', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let organiser: string;
  let cleaner: string;
  let otherCleaner: string;
  let outsider: string;
  let admin: string;
  const http = () => request(app.getHttpServer());
  const today = businessDate();

  const day = async (token: string, date = today) =>
    (await http().get(`/api/v1/facility/day?date=${date}`).set(bearer(token)).expect(200))
      .body as DayJson;
  const status = async (token: string) =>
    (await http().get('/api/v1/facility/status').set(bearer(token)).expect(200)).body as StatusJson;

  /** A phone-sized camera photo, uploaded through the signed URL; its file id. */
  const upload = async (token: string): Promise<number> => {
    const body = await sharp({
      create: { width: 3000, height: 4000, channels: 3, background: { r: 90, g: 140, b: 120 } },
    })
      .jpeg({ quality: 90 })
      .toBuffer();
    const issued = (
      await http()
        .post('/api/v1/files/presign')
        .set(bearer(token))
        .send({ kind: 'facility.photo_upload', contentType: 'image/jpeg', sizeBytes: body.length })
        .expect(201)
    ).body as { fileId: number; uploadUrl: string };
    await http().put(issued.uploadUrl).set('Content-Type', 'image/jpeg').send(body).expect(204);
    return issued.fileId;
  };

  const takePhoto = async (token: string, taskId: number, deviceTakenAt?: string) => {
    const fileId = await upload(token);
    return (
      await http()
        .post('/api/v1/facility/photos')
        .set(bearer(token))
        .set(idempotency())
        .send({ fileId, taskId, deviceTakenAt })
        .expect(201)
    ).body as PhotoJson;
  };

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    const token = async (role: string) =>
      (await login(app, await seedUser(app, { roles: [role] }))).accessToken;
    admin = await token('ADMIN');
    cleaner = await token('CLEANER');
    otherCleaner = await token('CLEANER');
    outsider = await token('DRIVER');
    // The floor organiser's rights through a custom role: the system role is shared with the till
    // codes' change, the rights are what the screens check.
    organiser = await customRoleUser(app, admin, ['facility.checks.record']);
    // The migration's seed, the paper sheet's columns (each test file starts from empty tables).
    const point = (
      kind: string,
      name: string,
      minValue: string | null,
      maxValue: string | null,
      sortOrder: number,
    ) =>
      http()
        .post('/api/v1/facility/points')
        .set(bearer(admin))
        .set(idempotency())
        .send({ kind, name, minValue, maxValue, sortOrder, active: true })
        .expect(201);
    for (let n = 1; n <= 6; n += 1) await point('CHILLER', `Хөргүүр ${n}`, '1', '5', n);
    for (let n = 1; n <= 10; n += 1) await point('FREEZER', `Хөлдөөгч ${n}`, null, '-18', 100 + n);
    await point('HALL_TEMP', 'Заалны хэм', '18', '22', 201);
    await point('HALL_HUMIDITY', 'Заалны чийгшил', '40', '60', 202);
    let order = 0;
    for (const name of ['Шал угаалт', 'Гадаргуу арчих', 'Хог хаягдал']) {
      order += 1;
      await http()
        .post('/api/v1/facility/tasks')
        .set(bearer(admin))
        .set(idempotency())
        .send({ name, sortOrder: order, active: true })
        .expect(201);
    }
  });
  afterAll(async () => {
    await sql.end();
    await app.close();
  });

  it('gives each side only its own screens', async () => {
    await http().get('/api/v1/facility/day').set(bearer(cleaner)).expect(403);
    await http().get('/api/v1/facility/day').set(bearer(outsider)).expect(403);
    await http().get('/api/v1/facility/photos/mine').set(bearer(organiser)).expect(403);
    // The task list is the cleaner's and the organiser's alike.
    await http().get('/api/v1/facility/setup').set(bearer(cleaner)).expect(200);
    await http().get('/api/v1/facility/setup').set(bearer(organiser)).expect(200);
    await http().get('/api/v1/facility/setup').set(bearer(outsider)).expect(403);
    const nothing = await status(outsider);
    expect(nothing).toMatchObject({ missingReadings: 0, unratedPhotos: 0, tasksWithoutPhoto: 0 });
    const sheet = await day(organiser);
    expect(
      sheet.points.map((point) => point.kind).filter((kind) => kind === 'CHILLER'),
    ).toHaveLength(6);
    expect(sheet.points.filter((point) => point.kind === 'FREEZER')).toHaveLength(10);
    expect(sheet.tasks.map((task) => task.name)).toEqual([
      'Шал угаалт',
      'Гадаргуу арчих',
      'Хог хаягдал',
    ]);
    expect(sheet.missingReadings).toBe(18);
    expect((await status(organiser)).readingsTotal).toBe(18);
  });

  it('keeps an out-of-range reading and marks it; a reading typed again replaces it', async () => {
    const sheet = await day(organiser);
    const chiller = sheet.points.find((point) => point.kind === 'CHILLER');
    const freezer = sheet.points.find((point) => point.kind === 'FREEZER');
    if (!chiller || !freezer) throw new Error('seed missing');
    const put = (readings: unknown[]) =>
      http()
        .put(`/api/v1/facility/day/${today}/readings`)
        .set(bearer(organiser))
        .send({ readings });
    const first = (
      await put([
        { pointId: chiller.id, value: '17.9' },
        { pointId: freezer.id, value: '-20.5' },
      ]).expect(200)
    ).body as DayJson;
    const byId = (body: DayJson, id: number) => body.points.find((point) => point.id === id);
    expect(byId(first, chiller.id)?.reading).toMatchObject({ value: '17.9', outOfRange: true });
    expect(byId(first, freezer.id)?.reading).toMatchObject({ value: '-20.5', outOfRange: false });
    expect(first.missingReadings).toBe(16);
    expect(first.outOfRange).toBe(1);

    const second = (
      await put([{ pointId: chiller.id, value: '4', note: 'Хаалгыг засуулсан' }]).expect(200)
    ).body as DayJson;
    expect(byId(second, chiller.id)?.reading).toMatchObject({
      value: '4.0',
      outOfRange: false,
      note: 'Хаалгыг засуулсан',
    });
    expect(second.outOfRange).toBe(0);
    await put([{ pointId: chiller.id, value: 'abc' }]).expect(422);
    // A day gone by stays as it was.
    await http()
      .put(`/api/v1/facility/day/${addDays(today, -1)}/readings`)
      .set(bearer(organiser))
      .send({ readings: [{ pointId: chiller.id, value: '3' }] })
      .expect(422);
    expect((await status(organiser)).missingReadings).toBe(16);
  });

  it('stamps a cleaner’s photo with the server’s time, small, and lists it by time', async () => {
    const task = (await day(organiser)).tasks[0];
    if (!task) throw new Error('no task');
    expect((await status(cleaner)).tasksWithoutPhoto).toBe(3);
    const skewed = new Date(Date.now() - 3 * 3_600_000).toISOString();
    const first = await takePhoto(cleaner, task.id, skewed);
    expect(first).toMatchObject({ checkDate: today, taskName: 'Шал угаалт', rating: null });
    expect(first.clockSkewed).toBe(true);
    expect(first.url).toMatch(/^\/api\/v1\/files\/public\/.+\.jpg$/);
    const picture = await http()
      .get(first.url ?? '')
      .expect(200);
    const meta = await sharp(picture.body as Buffer).metadata();
    expect(meta.format).toBe('jpeg');
    expect(Math.max(meta.width, meta.height)).toBe(1024);
    expect((picture.body as Buffer).length).toBeLessThan(300 * 1024);

    const second = await takePhoto(otherCleaner, task.id, new Date().toISOString());
    expect(second.clockSkewed).toBe(false);
    const sheet = await day(organiser);
    expect(sheet.photos.map((photo) => photo.id)).toEqual([first.id, second.id]);
    expect(sheet.unratedPhotos).toBe(2);
    expect(sheet.tasksWithoutPhoto).toBe(2);
    expect((await status(cleaner)).myPhotosToday).toBe(1);

    const mine = (await http().get('/api/v1/facility/photos/mine').set(bearer(cleaner)).expect(200))
      .body as PhotoJson[];
    expect(mine.map((photo) => photo.id)).toEqual([first.id]);

    // Another person's upload is not theirs to use.
    const foreign = await upload(cleaner);
    await http()
      .post('/api/v1/facility/photos')
      .set(bearer(otherCleaner))
      .set(idempotency())
      .send({ fileId: foreign, taskId: task.id })
      .expect(403);
  });

  it('lets the organiser rate photos within their days, and purges old pictures', async () => {
    const sheet = await day(organiser);
    const [photo] = sheet.photos;
    if (!photo) throw new Error('no photo');
    await http()
      .put(`/api/v1/facility/photos/${photo.id}/rating`)
      .set(bearer(cleaner))
      .send({ rating: 'GOOD' })
      .expect(403);
    const rated = (
      await http()
        .put(`/api/v1/facility/photos/${photo.id}/rating`)
        .set(bearer(organiser))
        .send({ rating: 'POOR', note: 'Буланд шороо үлдсэн' })
        .expect(200)
    ).body as PhotoJson;
    expect(rated).toMatchObject({ rating: 'POOR', ratingNote: 'Буланд шороо үлдсэн' });
    expect((await status(organiser)).unratedPhotos).toBe(1);

    // A photo of long ago: no more rating, and its picture goes with the nightly purge.
    await sql.query('UPDATE facility_photos SET check_date = $1 WHERE id = $2', [
      addDays(today, -120),
      photo.id,
    ]);
    await http()
      .put(`/api/v1/facility/photos/${photo.id}/rating`)
      .set(bearer(organiser))
      .send({ rating: 'GOOD' })
      .expect(422);
    expect(await app.get(FacilityService).purgeOldPhotos()).toBe(1);
    const old = (
      await http().get(`/api/v1/facility/photos/${photo.id}`).set(bearer(organiser)).expect(200)
    ).body as PhotoJson;
    expect(old).toMatchObject({ url: null, rating: 'POOR', rateable: false });
    expect(await app.get(FacilityService).purgeOldPhotos()).toBe(0);
  });

  it('lets the settings change the points and tasks', async () => {
    await http()
      .post('/api/v1/facility/points')
      .set(bearer(organiser))
      .set(idempotency())
      .send({
        kind: 'FREEZER',
        name: 'Хөлдөөгч 11',
        minValue: null,
        maxValue: '-18',
        sortOrder: 111,
        active: true,
      })
      .expect(403);
    const point = (
      await http()
        .post('/api/v1/facility/points')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          kind: 'FREEZER',
          name: 'Хөлдөөгч 11',
          minValue: null,
          maxValue: '-18',
          sortOrder: 111,
          active: true,
        })
        .expect(201)
    ).body as { id: number };
    await http()
      .put(`/api/v1/facility/points/${point.id}`)
      .set(bearer(admin))
      .send({
        kind: 'FREEZER',
        name: 'Хөлдөөгч 11',
        minValue: '-5',
        maxValue: '-18',
        sortOrder: 111,
        active: true,
      })
      .expect(422);
    await http()
      .put(`/api/v1/facility/points/${point.id}`)
      .set(bearer(admin))
      .send({
        kind: 'FREEZER',
        name: 'Хөлдөөгч 11',
        minValue: null,
        maxValue: '-18',
        sortOrder: 111,
        active: false,
      })
      .expect(200);
    expect((await day(organiser)).points.some((one) => one.id === point.id)).toBe(false);
  });

  it('gives the organiser the cleaning tasks, the day by cleaner and the month’s table', async () => {
    // The organiser keeps the task list now (owner 2026-12-02); a cleaner still may not.
    const send = (token: string, expected: number) =>
      http()
        .post('/api/v1/facility/tasks')
        .set(bearer(token))
        .set(idempotency())
        .send({ name: 'Шил арчих', sortOrder: 9, active: true })
        .expect(expected);
    await send(cleaner, 403);
    const task = (await send(organiser, 201)).body as { id: number };
    await http()
      .put(`/api/v1/facility/tasks/${task.id}`)
      .set(bearer(organiser))
      .send({ name: 'Цонхны шил арчих', sortOrder: 9, active: true })
      .expect(200);

    const shot = await takePhoto(otherCleaner, task.id);
    await http()
      .put(`/api/v1/facility/photos/${shot.id}/rating`)
      .set(bearer(organiser))
      .send({ rating: 'GOOD' })
      .expect(200);
    await http().get('/api/v1/facility/cleaning').set(bearer(cleaner)).expect(403);
    const all = (await http().get('/api/v1/facility/cleaning').set(bearer(organiser)).expect(200))
      .body as {
      tasks: { id: number; name: string; photoCount: number }[];
      cleaners: { id: number; photos: number; unrated: number }[];
      photos: PhotoJson[];
    };
    expect(all.tasks.find((one) => one.id === task.id)).toMatchObject({
      name: 'Цонхны шил арчих',
      photoCount: 1,
    });
    const other = all.cleaners.find((one) => one.id === shot.takenById);
    expect(other?.photos).toBeGreaterThan(other?.unrated ?? 0);
    expect(all.photos.every((one) => one.kind === 'CLEANING')).toBe(true);
    const one = (
      await http()
        .get(`/api/v1/facility/cleaning?takenBy=${shot.takenById}`)
        .set(bearer(organiser))
        .expect(200)
    ).body as { photos: PhotoJson[] };
    expect(one.photos.length).toBe(other?.photos);
    expect(one.photos.every((photo) => photo.takenById === shot.takenById)).toBe(true);

    const month = today.slice(0, 7);
    await http()
      .get(`/api/v1/facility/cleaning/month?month=${month}`)
      .set(bearer(cleaner))
      .expect(403);
    await http()
      .get('/api/v1/facility/cleaning/month?month=2026-13')
      .set(bearer(organiser))
      .expect(422);
    const table = (
      await http()
        .get(`/api/v1/facility/cleaning/month?month=${month}`)
        .set(bearer(organiser))
        .expect(200)
    ).body as {
      daysInMonth: number;
      rows: {
        userId: number;
        photos: number;
        good: number;
        unrated: number;
        days: { date: string; good: number }[];
      }[];
    };
    expect(table.daysInMonth).toBeGreaterThanOrEqual(28);
    const row = table.rows.find((one) => one.userId === shot.takenById);
    expect(row?.good).toBeGreaterThanOrEqual(1);
    expect(row?.days.find((cell) => cell.date === today)?.good).toBeGreaterThanOrEqual(1);
  });
});

interface ReviewJson {
  id: number;
  reviewDate: string;
  sellerId: number;
  note: string | null;
  scores: { criterionId: number; criterionName: string; rating: string }[];
  photos: { id: number; kind: string; reviewId: number | null; url: string | null }[];
}
interface HandoverJson {
  date: string;
  criteria: { id: number; name: string }[];
  sellers: { id: number; fullName: string; reviewed: boolean; shelfPhotos: number }[];
  reviews: ReviewJson[];
  shelf: { id: number; takenById: number; media: string; url: string | null }[];
}

describe('«Ээлжийн үнэлгээ»: sellers’ shelf photos and the 16:00 handover review (ADR-0273)', () => {
  let app: NestExpressApplication;
  let admin: string;
  let organiser: string;
  let seller: string;
  let sellerId: number;
  let otherSeller: string;
  let cleaner: string;
  const http = () => request(app.getHttpServer());

  const upload = async (token: string): Promise<number> => {
    const body = await sharp({
      create: { width: 1200, height: 1600, channels: 3, background: { r: 200, g: 180, b: 90 } },
    })
      .jpeg({ quality: 80 })
      .toBuffer();
    const issued = (
      await http()
        .post('/api/v1/files/presign')
        .set(bearer(token))
        .send({ kind: 'facility.photo_upload', contentType: 'image/jpeg', sizeBytes: body.length })
        .expect(201)
    ).body as { fileId: number; uploadUrl: string };
    await http().put(issued.uploadUrl).set('Content-Type', 'image/jpeg').send(body).expect(204);
    return issued.fileId;
  };
  const photo = async (token: string, kind: string, expected = 201) => {
    const fileId = await upload(token);
    return (
      await http()
        .post('/api/v1/facility/photos')
        .set(bearer(token))
        .set(idempotency())
        .send({ fileId, kind })
        .expect(expected)
    ).body as { id: number; kind: string; taskName: string; taskId: number | null };
  };
  const sheet = async () =>
    (await http().get('/api/v1/facility/handover').set(bearer(organiser)).expect(200))
      .body as HandoverJson;

  beforeAll(async () => {
    app = await createHttpApp();
    const user = async (role: string) => {
      const seeded = await seedUser(app, { roles: [role] });
      return { id: seeded.id, token: (await login(app, seeded)).accessToken };
    };
    admin = (await user('ADMIN')).token;
    const one = await user('SELLER');
    seller = one.token;
    sellerId = one.id;
    otherSeller = (await user('SELLER')).token;
    cleaner = (await user('CLEANER')).token;
    organiser = await customRoleUser(app, admin, ['facility.checks.record']);
    let order = 0;
    for (const name of ['Барааны өрөлт', 'Үнийн шошго', 'Хувцаслалт']) {
      order += 1;
      await http()
        .post('/api/v1/facility/handover/criteria')
        .set(bearer(admin))
        .set(idempotency())
        .send({ name, sortOrder: order, active: true })
        .expect(201);
    }
  });
  afterAll(async () => {
    await app.close();
  });

  it('takes a seller’s shelf photo with their right only', async () => {
    await photo(cleaner, 'SHELF', 403);
    await photo(seller, 'CLEANING', 403);
    const shelf = await photo(seller, 'SHELF');
    expect(shelf).toMatchObject({ kind: 'SHELF', taskId: null, taskName: 'Лангууны зураг' });
    const status = (await http().get('/api/v1/facility/status').set(bearer(seller)).expect(200))
      .body as { myShelfPhotosToday: number; shelfDue: boolean; reviewedToday: boolean };
    expect(status).toMatchObject({ myShelfPhotosToday: 1, shelfDue: false, reviewedToday: false });
    const mine = (await http().get('/api/v1/facility/photos/mine').set(bearer(seller)).expect(200))
      .body as { id: number }[];
    expect(mine.map((one) => one.id)).toEqual([shelf.id]);
  });

  it('reviews a seller on every criterion with evidence, replaces it the same day, and shows it', async () => {
    await http().get('/api/v1/facility/handover').set(bearer(seller)).expect(403);
    const before = await sheet();
    expect(before.criteria.map((one) => one.name)).toEqual([
      'Барааны өрөлт',
      'Үнийн шошго',
      'Хувцаслалт',
    ]);
    expect(before.sellers).toHaveLength(2);
    expect(before.sellers.find((one) => one.id === sellerId)).toMatchObject({
      reviewed: false,
      shelfPhotos: 1,
    });
    expect(
      (await http().get('/api/v1/facility/status').set(bearer(organiser)).expect(200)).body,
    ).toMatchObject({ sellersTotal: 2, sellersNotReviewed: 2 });

    const [a, b, c] = before.criteria;
    if (!a || !b || !c) throw new Error('criteria missing');
    const evidence = await photo(organiser, 'REVIEW');
    const send = (body: object, token = organiser) =>
      http().put('/api/v1/facility/handover/reviews').set(bearer(token)).send(body);
    // Every criterion is rated.
    await send({ sellerId, scores: [{ criterionId: a.id, rating: 'GOOD' }] }).expect(422);
    await send({ sellerId, scores: [{ criterionId: a.id, rating: 'GOOD' }] }, otherSeller).expect(
      403,
    );
    const first = (
      await send({
        sellerId,
        scores: [
          { criterionId: a.id, rating: 'GOOD' },
          { criterionId: b.id, rating: 'POOR' },
          { criterionId: c.id, rating: 'FAIR' },
        ],
        note: 'Шошго дутуу',
        photoIds: [evidence.id],
      }).expect(200)
    ).body as ReviewJson;
    expect(first.scores.map((one) => one.rating)).toEqual(['GOOD', 'POOR', 'FAIR']);
    expect(first.photos.map((one) => one.id)).toEqual([evidence.id]);
    expect(first.note).toBe('Шошго дутуу');

    // The same photo is not another review's; the same day's review is replaced.
    const again = (
      await send({
        sellerId,
        scores: [
          { criterionId: a.id, rating: 'GOOD' },
          { criterionId: b.id, rating: 'GOOD' },
          { criterionId: c.id, rating: 'GOOD' },
        ],
      }).expect(200)
    ).body as ReviewJson;
    expect(again.id).toBe(first.id);
    expect(again.scores.map((one) => one.rating)).toEqual(['GOOD', 'GOOD', 'GOOD']);
    expect(again.note).toBeNull();
    expect(again.photos).toHaveLength(1);

    const after = await sheet();
    expect(after.sellers.find((one) => one.id === sellerId)?.reviewed).toBe(true);
    expect(after.reviews).toHaveLength(1);
    expect(
      (await http().get('/api/v1/facility/status').set(bearer(organiser)).expect(200)).body,
    ).toMatchObject({ sellersNotReviewed: 1 });

    const mine = (
      await http().get('/api/v1/facility/handover/mine').set(bearer(seller)).expect(200)
    ).body as ReviewJson[];
    expect(mine.map((one) => one.id)).toEqual([first.id]);
    expect(
      (await http().get('/api/v1/facility/handover/mine').set(bearer(otherSeller)).expect(200))
        .body,
    ).toEqual([]);
    expect(
      (await http().get('/api/v1/facility/status').set(bearer(seller)).expect(200)).body,
    ).toMatchObject({ reviewedToday: true });
  });

  it('lets the settings change the criteria', async () => {
    await http()
      .post('/api/v1/facility/handover/criteria')
      .set(bearer(organiser))
      .set(idempotency())
      .send({ name: 'Нөөц', sortOrder: 9, active: true })
      .expect(403);
    const [first] = (await sheet()).criteria;
    if (!first) throw new Error('criteria missing');
    await http()
      .put(`/api/v1/facility/handover/criteria/${first.id}`)
      .set(bearer(admin))
      .send({ name: first.name, sortOrder: 1, active: false })
      .expect(200);
    expect((await sheet()).criteria).toHaveLength(2);
    const all = (
      await http().get('/api/v1/facility/handover/criteria').set(bearer(organiser)).expect(200)
    ).body as unknown[];
    expect(all).toHaveLength(3);

    // A criterion counts in the seller's KPI only once someone ticks it (ADR-0392); a save that
    // does not say leaves it as it was.
    const save = async (changes: Record<string, unknown>) =>
      (
        await http()
          .put(`/api/v1/facility/handover/criteria/${first.id}`)
          .set(bearer(admin))
          .send({ name: first.name, sortOrder: 1, active: false, ...changes })
          .expect(200)
      ).body as { inKpi: boolean };
    expect(await save({})).toMatchObject({ inKpi: false });
    expect(await save({ inKpi: true })).toMatchObject({ inKpi: true });
    expect(await save({})).toMatchObject({ inKpi: true });
  });

  it('rates a counter’s media for the month’s KPI, and shows the seller the reason (ADR-0392)', async () => {
    const today = businessDate();
    const sql = await connectAs('app');
    try {
      const { id } = await photo(otherSeller, 'SHELF');
      const move = (day: string) =>
        sql.query(`UPDATE facility_photos SET check_date = $2 WHERE id = $1`, [id, day]);
      const rate = (body: Record<string, unknown>) =>
        http().put(`/api/v1/facility/photos/${id}/rating`).set(bearer(organiser)).send(body);
      const waiting = async (day: string) =>
        (
          (
            await http()
              .get(`/api/v1/facility/handover?date=${day}`)
              .set(bearer(organiser))
              .expect(200)
          ).body as { unratedDays: { date: string; count: number }[] }
        ).unratedDays.find((one) => one.date === day)?.count ?? 0;
      const mine = async () =>
        (
          (
            await http()
              .get('/api/v1/facility/handover/mine/videos')
              .set(bearer(otherSeller))
              .expect(200)
          ).body as { id: number; rating: string; ratingNote: string | null }[]
        ).filter((one) => one.id === id);

      // Older than the days a counter's media may be rated: nobody is asked for it any more.
      await move(addDays(today, -45));
      await rate({ rating: 'GOOD' }).expect(422);
      expect(await waiting(addDays(today, -45))).toBe(0);
      // A cleaning photo would be long past its days here; the KPI's month still needs the counter's.
      const oldest = addDays(today, -44);
      await move(oldest);
      expect(await waiting(oldest)).toBe(1);
      expect(await mine()).toEqual([]);
      await rate({ rating: 'POOR', note: 'Шошго дутуу' }).expect(200);
      expect(await waiting(oldest)).toBe(0);
      expect(await mine()).toEqual([
        expect.objectContaining({ rating: 'POOR', ratingNote: 'Шошго дутуу' }),
      ]);
      await http().get('/api/v1/facility/handover/mine/videos').set(bearer(cleaner)).expect(403);
      await sql.query(
        `UPDATE facility_photos SET rating = NULL, rating_note = NULL, rated_at = NULL,
                              rated_by = NULL, check_date = $2 WHERE id = $1`,
        [id, today],
      );
    } finally {
      await sql.end();
    }
  });

  it('takes a seller’s counter video, plays it by byte ranges, adds up the month and cleans it (ADR-0312)', async () => {
    // What a phone's camera writes: an ISO media file, «ftyp» after its four size bytes.
    const body = Buffer.concat([
      Buffer.from([0, 0, 0, 24]),
      Buffer.from('ftypmp42', 'latin1'),
      Buffer.alloc(4000, 7),
    ]);
    const presign = (token: string) =>
      http()
        .post('/api/v1/files/presign')
        .set(bearer(token))
        .send({ kind: 'facility.shelf_video', contentType: 'video/mp4', sizeBytes: body.length });
    await presign(cleaner).expect(403);
    const issued = (await presign(seller).expect(201)).body as {
      fileId: number;
      uploadUrl: string;
    };
    await http().put(issued.uploadUrl).set('Content-Type', 'video/mp4').send(body).expect(204);

    const send = (token: string, payload: Record<string, unknown>) =>
      http().post('/api/v1/facility/photos').set(bearer(token)).set(idempotency()).send(payload);
    // Another seller cannot attach this upload; a video is a counter's only.
    await send(otherSeller, { fileId: issued.fileId, kind: 'SHELF', media: 'VIDEO' }).expect(403);
    await send(seller, { fileId: issued.fileId, kind: 'REVIEW', media: 'VIDEO' }).expect(403);
    await send(organiser, { fileId: issued.fileId, kind: 'REVIEW', media: 'VIDEO' }).expect(422);
    const video = (
      await send(seller, { fileId: issued.fileId, kind: 'SHELF', media: 'VIDEO' }).expect(201)
    ).body as { id: number; media: string; sizeBytes: number; url: string; taskName: string };
    expect(video).toMatchObject({
      media: 'VIDEO',
      sizeBytes: body.length,
      taskName: 'Лангууны бичлэг',
    });

    // The organiser's sheet of the day (any day) carries every seller's counter media.
    expect((await sheet()).shelf.filter((one) => one.takenById === sellerId)).toEqual([
      expect.objectContaining({ media: 'IMAGE' }),
      expect.objectContaining({ id: video.id, media: 'VIDEO', url: video.url }),
    ]);
    const yesterday = (
      await http()
        .get(`/api/v1/facility/handover?date=${addDays(businessDate(), -1)}`)
        .set(bearer(organiser))
        .expect(200)
    ).body as HandoverJson;
    expect(yesterday.shelf).toEqual([]);

    // The player asks for parts of the file.
    const whole = await http().get(video.url).responseType('blob').expect(200);
    expect(whole.headers['accept-ranges']).toBe('bytes');
    expect((whole.body as Buffer).length).toBe(body.length);
    const part = await http()
      .get(video.url)
      .set('Range', 'bytes=4-11')
      .responseType('blob')
      .expect(206);
    expect(part.headers['content-range']).toBe(`bytes 4-11/${body.length}`);
    expect((part.body as Buffer).toString('latin1')).toBe('ftypmp42');
    const end = await http()
      .get(video.url)
      .set('Range', 'bytes=-10')
      .responseType('blob')
      .expect(206);
    expect((end.body as Buffer).length).toBe(10);
    await http().get(video.url).set('Range', `bytes=${body.length}-`).expect(416);

    // The month's storage: the admin alone.
    await http().get('/api/v1/facility/media/usage').set(bearer(organiser)).expect(403);
    const usage = async () =>
      (await http().get('/api/v1/facility/media/usage').set(bearer(admin)).expect(200)).body as {
        rows: { month: string; kind: string; media: string; count: number; bytes: number }[];
        bytes: number;
      };
    const before = await usage();
    const today = businessDate();
    expect(before.rows).toContainEqual({
      month: today.slice(0, 7),
      kind: 'SHELF',
      media: 'VIDEO',
      count: 1,
      bytes: body.length,
    });
    expect(before.rows.some((row) => row.kind === 'SHELF' && row.media === 'IMAGE')).toBe(true);

    // The cleanup: a preview, then the files leave the disk at once; rows and ratings stay.
    const range = { from: today, to: today, kinds: ['SHELF'] };
    await http()
      .post('/api/v1/facility/media/purge')
      .set(bearer(organiser))
      .send(range)
      .expect(403);
    await http()
      .post('/api/v1/facility/media/purge')
      .set(bearer(admin))
      .send({ ...range, from: addDays(today, 1) })
      .expect(422);
    const preview = (
      await http()
        .get(`/api/v1/facility/media/range?from=${today}&to=${today}&kinds=SHELF`)
        .set(bearer(admin))
        .expect(200)
    ).body as { count: number; bytes: number };
    expect(preview.count).toBeGreaterThanOrEqual(2);
    const freed = (
      await http().post('/api/v1/facility/media/purge').set(bearer(admin)).send(range).expect(200)
    ).body as { count: number; bytes: number };
    expect(freed).toEqual(preview);
    await http().get(video.url).expect(404);
    const mine = (await http().get('/api/v1/facility/photos/mine').set(bearer(seller)).expect(200))
      .body as { id: number; url: string | null; media: string }[];
    expect(mine.find((one) => one.id === video.id)).toMatchObject({ url: null, media: 'VIDEO' });
    const after = await usage();
    expect(after.rows.some((row) => row.kind === 'SHELF')).toBe(false);
    expect(after.bytes).toBe(before.bytes - freed.bytes);
    // The review's own evidence photos were not asked for and stay.
    expect(after.rows.some((row) => row.kind === 'REVIEW')).toBe(true);
    expect(
      (await http().post('/api/v1/facility/media/purge').set(bearer(admin)).send(range).expect(200))
        .body,
    ).toEqual({ count: 0, bytes: 0 });
  });
});
