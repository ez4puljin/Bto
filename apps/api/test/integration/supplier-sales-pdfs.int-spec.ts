import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createHttpApp } from '../harness/apps';
import { idempotency } from '../harness/catalog';
import { bearer, customRoleUser, login, seedUser } from '../harness/identity';

/** The history of the supplier report's PDFs (owner 2026-12-22): who, when, which conditions. */
describe('supplier sales PDFs', () => {
  let app: NestExpressApplication;
  let reader: string;
  let outsider: string;
  const path = '/api/v1/reports/supplier-sales/pdfs';
  const http = () => request(app.getHttpServer());
  const body = {
    from: '2026-12-07',
    to: '2026-12-22',
    tab: 'moves',
    byProduct: true,
  };

  beforeAll(async () => {
    app = await createHttpApp();
    const admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    reader = await customRoleUser(app, admin, ['reports.view']);
    outsider = await customRoleUser(app, admin, ['finance.read']);
  });

  afterAll(async () => {
    await app.close();
  });

  it('keeps every download once, newest first, a page at a time', async () => {
    const key = idempotency();
    for (let i = 0; i < 2; i += 1) {
      await http().post(path).set(bearer(reader)).set(key).send(body).expect(204);
    }
    await http()
      .post(path)
      .set(bearer(reader))
      .set(idempotency())
      .send({ ...body, tab: 'otherProducts', byProduct: false })
      .expect(204);
    const first = await http().get(path).query({ limit: 1 }).set(bearer(reader)).expect(200);
    expect(first.body.data).toHaveLength(1);
    expect(first.body.data[0]).toMatchObject({
      from: '2026-12-07',
      to: '2026-12-22',
      tab: 'otherProducts',
      byProduct: false,
      repUserId: null,
      repNames: [],
    });
    expect(first.body.data[0].userName).not.toBe('');
    expect(Date.parse(first.body.data[0].downloadedAt)).not.toBeNaN();
    const rest = await http()
      .get(path)
      .query({ cursor: first.body.nextCursor })
      .set(bearer(reader))
      .expect(200);
    expect(rest.body.data).toHaveLength(1);
    expect(rest.body.data[0]).toMatchObject({ tab: 'moves', byProduct: true });
    expect(rest.body.nextCursor).toBeNull();
  });

  it('refuses a wrong tab and a person without the reports', async () => {
    const post = (token: string, sent: object) =>
      http().post(path).set(bearer(token)).set(idempotency()).send(sent);
    await post(reader, { ...body, tab: 'tills' }).expect(422);
    await post(outsider, body).expect(403);
    await http().get(path).set(bearer(outsider)).expect(403);
  });
});
