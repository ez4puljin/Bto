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
});
