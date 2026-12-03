import type { NestExpressApplication } from '@nestjs/platform-express';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { PermissionHoldersService, UserNamesService } from '../../src/modules/identity';
import { userExtraPermissions } from '../../src/modules/identity/schema';
import { createHttpApp } from '../harness/apps';
import { bearer, login, seedUser } from '../harness/identity';

interface PersonJson {
  id: number;
  admin: boolean;
  positionPermissions: string[];
  extraPermissions: string[];
}

describe('Staff app menus: a person’s own menu rights on top of their position (ADR-0278)', () => {
  let app: NestExpressApplication;
  let db: Db;
  let admin: string;
  let adminId: number;
  let hr: string;
  const http = () => request(app.getHttpServer());
  const permissionsOf = async (token: string) =>
    (
      (await http().get('/api/v1/auth/me').set(bearer(token)).expect(200)).body as {
        permissions: string[];
      }
    ).permissions;

  beforeAll(async () => {
    app = await createHttpApp();
    db = app.get<Db>(DB);
    const adminUser = await seedUser(app, { roles: ['ADMIN'] });
    adminId = adminUser.id;
    admin = (await login(app, adminUser)).accessToken;
    hr = (await login(app, await seedUser(app, { roles: ['HR'] }))).accessToken;
  });
  afterAll(async () => {
    await app.close();
  });

  it('adds a menu right to one person at once, and takes it away again', async () => {
    const seller = await seedUser(app, { roles: ['SELLER'] });
    const token = (await login(app, seller)).accessToken;
    expect(await permissionsOf(token)).not.toContain('sales.orders.pick');

    const saved = await http()
      .put(`/api/v1/staff-app-menus/${seller.id}`)
      .set(bearer(admin))
      .send({ permissions: ['sales.orders.pick', 'problems.count'] })
      .expect(200);
    expect((saved.body as PersonJson).extraPermissions).toEqual([
      'problems.count',
      'sales.orders.pick',
    ]);
    // The very next request of the same session sees it (the guard resolves access per request).
    expect(await permissionsOf(token)).toEqual(
      expect.arrayContaining(['sales.orders.pick', 'problems.count']),
    );
    expect(await app.get(PermissionHoldersService).activeHolders('sales.orders.pick')).toContain(
      seller.id,
    );
    expect(
      await app.get(UserNamesService).holdersOf('sales.orders.pick', [seller.id, adminId]),
    ).toContain(seller.id);

    const list = await http().get('/api/v1/staff-app-menus').set(bearer(admin)).expect(200);
    const row = (list.body as { data: PersonJson[] }).data.find((one) => one.id === seller.id);
    expect(row?.extraPermissions).toEqual(['problems.count', 'sales.orders.pick']);
    expect(row?.admin).toBe(false);
    expect(
      (list.body as { data: PersonJson[] }).data.find((one) => one.id === adminId)?.admin,
    ).toBe(true);

    await http()
      .put(`/api/v1/staff-app-menus/${seller.id}`)
      .set(bearer(admin))
      .send({ permissions: ['problems.count'] })
      .expect(200);
    const after = await permissionsOf(token);
    expect(after).not.toContain('sales.orders.pick');
    expect(after).toContain('problems.count');
    const stored = await db
      .select({ code: userExtraPermissions.permissionCode })
      .from(userExtraPermissions)
      .where(eq(userExtraPermissions.userId, seller.id));
    expect(stored.map((one) => one.code)).toEqual(['problems.count']);
  });

  it('gives only the staff app menu rights, only by ADMIN, never to oneself', async () => {
    const person = await seedUser(app, { roles: ['SELLER'] });
    for (const code of ['identity.users.manage', 'finance.vouchers.post', 'ADMIN']) {
      await http()
        .put(`/api/v1/staff-app-menus/${person.id}`)
        .set(bearer(admin))
        .send({ permissions: [code] })
        .expect(422);
    }
    await http()
      .put(`/api/v1/staff-app-menus/${person.id}`)
      .set(bearer(hr))
      .send({ permissions: ['sales.orders.pick'] })
      .expect(403);
    await http().get('/api/v1/staff-app-menus').set(bearer(hr)).expect(403);
    await http()
      .put(`/api/v1/staff-app-menus/${adminId}`)
      .set(bearer(admin))
      .send({ permissions: ['sales.orders.pick'] })
      .expect(409);
    await http()
      .put('/api/v1/staff-app-menus/999999999')
      .set(bearer(admin))
      .send({ permissions: [] })
      .expect(404);
  });
});
