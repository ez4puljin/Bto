import type { NestExpressApplication } from '@nestjs/platform-express';
import { addMonths, businessDate } from '@tugeel/shared/time';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { inTransaction } from '../../src/common/db/transaction';
import { PositionsService } from '../../src/modules/hr';
import { syncSystemRolePositions } from '../../src/modules/hr/reference-data';
import { hrPositions } from '../../src/modules/hr/schema';
import {
  branches,
  roles,
  userCompanyRoles,
  userRoles,
  users,
} from '../../src/modules/identity/schema';
import { createHttpApp } from '../harness/apps';
import { idempotency } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';

interface PositionJson {
  id: number;
  name: string;
  roleId: number;
  permissions: string[];
  adminPosition: boolean;
  roleIds: number[];
  baseSalary: string | null;
  nextBaseSalary: string | null;
  nextEffectiveMonth: string | null;
  salaryHistory: { effectiveMonth: string; baseSalary: string }[];
  canAssign: boolean;
  grantsAdmin: boolean;
}

describe('HR positions: a position is the access (ADR-0274), dated salary, legacy rollout', () => {
  let app: NestExpressApplication;
  let db: Db;
  let admin: string;
  let hr: string;
  let noPay: string;
  let adminRole: number;
  let position: PositionJson;
  let staffId: number;
  const month = businessDate().slice(0, 7);
  const nextMonth = addMonths(`${month}-01`, 1).slice(0, 7);
  const http = () => request(app.getHttpServer());
  const card = (phone: string, positionId?: number | null) => ({
    firstName: 'Position',
    lastName: 'Test',
    phone,
    positionId,
    position: null,
    divisionId: null,
    employmentType: 'PERMANENT',
    gender: null,
    employedOn: null,
    scheduleId: null,
  });
  const body = (
    name: string,
    baseSalary: string | null,
    permissions: string[] = [],
    grantsAdmin = false,
  ) => ({ name, baseSalary, permissions, grantsAdmin });
  const rolesOf = async (userId: number) =>
    (
      await db
        .select({ roleId: userRoles.roleId })
        .from(userRoles)
        .where(eq(userRoles.userId, userId))
    )
      .map((row) => row.roleId)
      .sort((a, b) => a - b);
  const permissionsOf = async (token: string) =>
    (
      (await http().get('/api/v1/auth/me').set(bearer(token)).expect(200)).body as {
        permissions: string[];
      }
    ).permissions;

  beforeAll(async () => {
    app = await createHttpApp();
    db = app.get<Db>(DB);
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    hr = (await login(app, await seedUser(app, { roles: ['HR'] }))).accessToken;
    const [adminRow] = await db.select({ id: roles.id }).from(roles).where(eq(roles.code, 'ADMIN'));
    adminRole = adminRow!.id;
    const privateRole = await http()
      .post('/api/v1/roles')
      .set(bearer(admin))
      .send({
        name: 'Position HR without payroll',
        permissions: ['hr.attendance.view', 'hr.attendance.manage'],
      })
      .expect(201);
    const person = await seedUser(app);
    await http()
      .patch(`/api/v1/users/${person.id}`)
      .set(bearer(admin))
      .send({ roleIds: [(privateRole.body as { id: number }).id] })
      .expect(200);
    noPay = (await login(app, person)).accessToken;
  });
  afterAll(async () => {
    await app.close();
  });

  it('gives every system role a position named by its label, once', async () => {
    const owned = await db
      .select({ name: hrPositions.name, code: roles.code })
      .from(hrPositions)
      .innerJoin(roles, eq(roles.id, hrPositions.roleId));
    expect(owned).toEqual(
      expect.arrayContaining([
        { name: 'Кассчин', code: 'POS_CASHIER' },
        { name: 'Админ', code: 'ADMIN' },
      ]),
    );
    const again = await inTransaction(db, (tx) => syncSystemRolePositions(tx));
    expect(again).toBe(0);
  });

  it('only ADMIN configures positions, and new staff must select one', async () => {
    await http()
      .post('/api/v1/hr/positions')
      .set(bearer(hr))
      .send(body('Forbidden', '1'))
      .expect(403);
    await http()
      .post('/api/v1/hr/staff')
      .set(bearer(admin))
      .set(idempotency())
      .send({ ...card('88110101'), password: 'Position-2026' })
      .expect(422);
    position = (
      await http()
        .post('/api/v1/hr/positions')
        .set(bearer(admin))
        .send(body('Shared staff', '1000000', ['sales.orders.read', 'partners.customers.read']))
        .expect(201)
    ).body as PositionJson;
    expect(position).toMatchObject({
      baseSalary: '1000000.00',
      nextBaseSalary: null,
      salaryHistory: [{ effectiveMonth: month, baseSalary: '1000000.00' }],
      permissions: ['partners.customers.read', 'sales.orders.read'],
      grantsAdmin: false,
      adminPosition: false,
    });
    expect(position.roleIds).toEqual([position.roleId]);
    // The position's own role carries its name.
    const [own] = await db
      .select({ name: roles.name, isSystem: roles.isSystem })
      .from(roles)
      .where(eq(roles.id, position.roleId));
    expect(own).toEqual({ name: 'Shared staff', isSystem: false });
    // An admin-only right cannot be given by ticking: it comes with «Админ».
    await http()
      .post('/api/v1/hr/positions')
      .set(bearer(admin))
      .send(body('Sneaky', '1', ['identity.roles.manage']))
      .expect(422);
    const created = await http()
      .post('/api/v1/hr/staff')
      .set(bearer(admin))
      .set(idempotency())
      .send({ ...card('88110102', position.id), password: 'Position-2026' })
      .expect(201);
    staffId = (created.body as { userId: number }).userId;
    expect(created.body).toMatchObject({
      positionId: position.id,
      position: position.name,
      positionBaseSalary: '1000000.00',
      positionSalaryEffectiveMonth: month,
    });
    expect(await rolesOf(staffId)).toEqual([position.roleId]);
  });

  it('changes rights at once through the role, salary next month, without touching credentials or scopes', async () => {
    const [branch] = await db
      .insert(branches)
      .values({ code: 'POSITION', name: 'Position scope' })
      .returning({ id: branches.id });
    if (!branch) throw new Error('test branch was not inserted');
    await http()
      .patch(`/api/v1/users/${staffId}`)
      .set(bearer(admin))
      .send({ scopes: { branchIds: [branch.id], warehouseIds: [] } })
      .expect(200);
    const [before] = await db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, staffId));
    // A position-managed account's roles are not edited by hand.
    await http()
      .patch(`/api/v1/users/${staffId}`)
      .set(bearer(admin))
      .send({ roleIds: [] })
      .expect(422);
    const staffToken = (
      await login(app, { username: 'p88110102', phone: '88110102', password: 'Position-2026' })
    ).accessToken;
    for (const baseSalary of ['1200000', '1300000']) {
      position = (
        await http()
          .put(`/api/v1/hr/positions/${position.id}`)
          .set(bearer(admin))
          .send(body('Renamed shared staff', baseSalary, ['catalog.products.manage']))
          .expect(200)
      ).body as PositionJson;
    }
    expect(position).toMatchObject({
      baseSalary: '1000000.00',
      nextBaseSalary: '1300000.00',
      nextEffectiveMonth: nextMonth,
      permissions: ['catalog.products.manage'],
    });
    expect(position.salaryHistory).toHaveLength(2);
    expect(await permissionsOf(staffToken)).toEqual(['catalog.products.manage']);
    const [renamed] = await db
      .select({ name: roles.name })
      .from(roles)
      .where(eq(roles.id, position.roleId));
    expect(renamed?.name).toBe('Renamed shared staff');
    // «Админ» on the position adds ADMIN to its staff, mirrored to the company, and goes again.
    position = (
      await http()
        .put(`/api/v1/hr/positions/${position.id}`)
        .set(bearer(admin))
        .send(body('Renamed shared staff', '1300000', ['catalog.products.manage'], true))
        .expect(200)
    ).body as PositionJson;
    expect(position.grantsAdmin).toBe(true);
    expect(await rolesOf(staffId)).toEqual([adminRole, position.roleId].sort((a, b) => a - b));
    const mirror = await db
      .select({ roleId: userCompanyRoles.roleId })
      .from(userCompanyRoles)
      .where(eq(userCompanyRoles.userId, staffId));
    expect(mirror.map((row) => row.roleId).sort((a, b) => a - b)).toEqual(
      [adminRole, position.roleId].sort((a, b) => a - b),
    );
    position = (
      await http()
        .put(`/api/v1/hr/positions/${position.id}`)
        .set(bearer(admin))
        .send(body('Renamed shared staff', '1300000', ['catalog.products.manage']))
        .expect(200)
    ).body as PositionJson;
    expect(await rolesOf(staffId)).toEqual([position.roleId]);
    const [after] = await db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, staffId));
    expect(after?.passwordHash).toBe(before?.passwordHash);
    expect(
      (await http().get(`/api/v1/users/${staffId}`).set(bearer(admin)).expect(200)).body,
    ).toMatchObject({ scopes: { branchIds: [branch.id], warehouseIds: [] } });
    const rates = app.get(PositionsService);
    expect((await rates.baseSalariesForUsers(db, [staffId], month)).get(staffId)?.baseSalary).toBe(
      '1000000.00',
    );
    expect(
      (await rates.baseSalariesForUsers(db, [staffId], nextMonth)).get(staffId)?.baseSalary,
    ).toBe('1300000.00');
    await http()
      .put(`/api/v1/hr/staff/${staffId}`)
      .set(bearer(admin))
      .send(card('88110102', null))
      .expect(422);
    await http()
      .put(`/api/v1/hr/staff/${staffId}/password`)
      .set(bearer(hr))
      .send({ password: 'Unexpected-2026' })
      .expect(403);
    const directory = (await http().get('/api/v1/hr/directory').set(bearer(hr)).expect(200))
      .body as { userId: number; position: string }[];
    expect(directory.find((row) => row.userId === staffId)?.position).toBe('Renamed shared staff');
    // Two positions cannot share a name: neither can their roles.
    const clash = await http()
      .post('/api/v1/hr/positions')
      .set(bearer(admin))
      .send(body('renamed shared staff', '1'))
      .expect(422);
    expect(clash.body).toMatchObject({ errors: [{ path: 'name', constraint: 'unique' }] });
  });

  it('keeps legacy staff unassigned until ADMIN maps them, and preserves the current month on reassignment', async () => {
    const legacy = await seedUser(app, { roles: ['OFFICE'] });
    await http()
      .put(`/api/v1/hr/staff/${legacy.id}`)
      .set(bearer(hr))
      .send(card(legacy.phone!, position.id))
      .expect(403);
    const mapped = await http()
      .put(`/api/v1/hr/staff/${legacy.id}`)
      .set(bearer(admin))
      .send(card(legacy.phone!, position.id))
      .expect(200);
    expect(mapped.body).toMatchObject({
      positionBaseSalary: null,
      positionNextBaseSalary: '1300000.00',
      positionNextEffectiveMonth: nextMonth,
      positionSalaryEffectiveMonth: nextMonth,
    });
    expect(await rolesOf(legacy.id)).toEqual([position.roleId]);
    expect(
      (await app.get(PositionsService).baseSalariesForUsers(db, [legacy.id], month)).has(legacy.id),
    ).toBe(false);
    const higher = (
      await http()
        .post('/api/v1/hr/positions')
        .set(bearer(admin))
        .send(body('Higher staff', '2000000', ['sales.orders.read']))
        .expect(201)
    ).body as PositionJson;
    await http()
      .put(`/api/v1/hr/staff/${staffId}`)
      .set(bearer(admin))
      .send(card('88110102', higher.id))
      .expect(200);
    const rates = app.get(PositionsService);
    expect((await rates.baseSalariesForUsers(db, [staffId], month)).get(staffId)?.baseSalary).toBe(
      '1000000.00',
    );
    expect(
      (await rates.baseSalariesForUsers(db, [staffId], nextMonth)).get(staffId)?.baseSalary,
    ).toBe('2000000.00');
  });

  it('reserves ADMIN assignment and existing ADMIN access for ADMIN, including self-edit protection', async () => {
    const adminPosition = (
      await http()
        .post('/api/v1/hr/positions')
        .set(bearer(admin))
        .send(body('Admin position', '3000000', [], true))
        .expect(201)
    ).body as PositionJson;
    await http()
      .post('/api/v1/hr/staff')
      .set(bearer(hr))
      .set(idempotency())
      .send({ ...card('88110103', adminPosition.id), password: 'Position-2026' })
      .expect(403);
    const asHr = (await http().get('/api/v1/hr/positions').set(bearer(hr)).expect(200))
      .body as PositionJson[];
    expect(asHr.every((row) => !row.canAssign)).toBe(true);
    expect(asHr.find((row) => row.id === adminPosition.id)).toMatchObject({
      grantsAdmin: true,
      canAssign: false,
    });
    // The ADMIN position itself is every right and cannot be narrowed.
    const adminItself = asHr.find((row) => row.adminPosition)!;
    expect(adminItself).toMatchObject({ grantsAdmin: true, roleId: adminRole });
    const kept = (
      await http()
        .put(`/api/v1/hr/positions/${adminItself.id}`)
        .set(bearer(admin))
        .send(body(adminItself.name, null, []))
        .expect(200)
    ).body as PositionJson;
    expect(kept.permissions).toContain('identity.roles.manage');
    // A position carried over from a role has no salary until one is typed; its first starts now.
    expect(kept).toMatchObject({ baseSalary: null, salaryHistory: [] });
    expect(
      (
        (
          await http()
            .put(`/api/v1/hr/positions/${adminItself.id}`)
            .set(bearer(admin))
            .send(body(adminItself.name, '0', []))
            .expect(200)
        ).body as PositionJson
      ).salaryHistory,
    ).toEqual([{ effectiveMonth: month, baseSalary: '0.00' }]);
    const currentAdmin = await seedUser(app, { roles: ['ADMIN'] });
    const own = (await login(app, currentAdmin)).accessToken;
    const self = await http()
      .put(`/api/v1/hr/staff/${currentAdmin.id}`)
      .set(bearer(own))
      .send(card(currentAdmin.phone!, position.id))
      .expect(409);
    expect(self.body).toMatchObject({ code: 'SELF_EDIT_FORBIDDEN' });
    await http()
      .put(`/api/v1/hr/staff/${currentAdmin.id}`)
      .set(bearer(hr))
      .send(card(currentAdmin.phone!))
      .expect(403);
  });

  it('refuses self moves and own-position right changes, and lets an ADMIN rename their own position', async () => {
    const employee = await seedUser(app, { roles: ['ADMIN'] });
    const positions: PositionJson[] = [];
    for (const salary of ['1000000', '2000000']) {
      positions.push(
        (
          await http()
            .post('/api/v1/hr/positions')
            .set(bearer(admin))
            .send(body(`ADMIN self guard ${salary}`, salary, [], true))
            .expect(201)
        ).body as PositionJson,
      );
    }
    const [lower, higher] = positions as [PositionJson, PositionJson];
    await http()
      .put(`/api/v1/hr/staff/${employee.id}`)
      .set(bearer(admin))
      .send(card(employee.phone!, lower.id))
      .expect(200);
    const own = (await login(app, employee)).accessToken;
    const beforeSalary = await app
      .get(PositionsService)
      .salarySchedulesForUsers(db, [employee.id], month);
    const refused = await http()
      .put(`/api/v1/hr/staff/${employee.id}`)
      .set(bearer(own))
      .send(card(employee.phone!, higher.id))
      .expect(409);
    expect(refused.body).toMatchObject({ code: 'SELF_EDIT_FORBIDDEN' });
    expect(
      await app.get(PositionsService).salarySchedulesForUsers(db, [employee.id], month),
    ).toEqual(beforeSalary);
    for (const change of [
      body('Must not save', '9000000', ['sales.orders.read'], true),
      body('Must not save', '9000000', [], false),
    ]) {
      const ownRights = await http()
        .put(`/api/v1/hr/positions/${lower.id}`)
        .set(bearer(own))
        .send(change)
        .expect(422);
      expect(ownRights.body).toMatchObject({
        code: 'VALIDATION_FAILED',
        errors: [{ path: 'permissions', constraint: 'ownPositionRoles' }],
      });
    }
    expect(
      (await http().get(`/api/v1/hr/positions/${lower.id}`).set(bearer(own)).expect(200)).body,
    ).toMatchObject({ name: lower.name, nextBaseSalary: null, grantsAdmin: true });
    expect(
      (
        await http()
          .put(`/api/v1/hr/positions/${lower.id}`)
          .set(bearer(own))
          .send(body('Allowed catalog edit', '1500000', [], true))
          .expect(200)
      ).body,
    ).toMatchObject({
      name: 'Allowed catalog edit',
      nextBaseSalary: '1500000.00',
      grantsAdmin: true,
    });
  });

  it('masks every HR salary response without payroll view, and archives without changing bound staff', async () => {
    const plainPosition = (
      await http()
        .post('/api/v1/hr/positions')
        .set(bearer(admin))
        .send(body('Private salary roleless', '1777777'))
        .expect(201)
    ).body as PositionJson;
    const registered = await http()
      .post('/api/v1/hr/staff')
      .set(bearer(admin))
      .set(idempotency())
      .send({ ...card('88110105', plainPosition.id), password: 'Position-2026' })
      .expect(201);
    const plainId = (registered.body as { userId: number }).userId;
    for (const action of [
      () => http().put(`/api/v1/hr/staff/${plainId}`).send(card('88110105', plainPosition.id)),
      () =>
        http()
          .put(`/api/v1/hr/staff/${plainId}/password`)
          .send({ password: 'Position-second-2026' }),
    ]) {
      expect((await action().set(bearer(noPay)).expect(200)).body).toMatchObject({
        positionBaseSalary: null,
        positionNextBaseSalary: null,
      });
    }
    const list = (await http().get('/api/v1/hr/positions').set(bearer(noPay)).expect(200))
      .body as PositionJson[];
    expect(
      list.every(
        (row) =>
          row.baseSalary === null && row.nextBaseSalary === null && row.salaryHistory.length === 0,
      ),
    ).toBe(true);
    const actions = [
      () => http().get('/api/v1/hr/staff'),
      () => http().put(`/api/v1/hr/staff/${staffId}/photo`).send({ fileId: null }),
      () => http().put(`/api/v1/hr/staff/${staffId}/details`).send({ children: [] }),
      () => http().put(`/api/v1/hr/staff/${staffId}/left`).send({ leftOn: null, reason: null }),
    ];
    for (const action of actions) {
      const result = await action().set(bearer(noPay)).expect(200);
      const rows = Array.isArray(result.body)
        ? (result.body as {
            positionBaseSalary: string | null;
            positionNextBaseSalary: string | null;
          }[])
        : [
            result.body as {
              positionBaseSalary: string | null;
              positionNextBaseSalary: string | null;
            },
          ];
      expect(
        rows.every((row) => row.positionBaseSalary === null && row.positionNextBaseSalary === null),
      ).toBe(true);
    }
    await http()
      .put(`/api/v1/hr/positions/${position.id}/archived`)
      .set(bearer(admin))
      .send({ archived: true })
      .expect(200);
    await http()
      .post('/api/v1/hr/staff')
      .set(bearer(admin))
      .set(idempotency())
      .send({ ...card('88110104', position.id), password: 'Position-2026' })
      .expect(422);
  });

  it("keeps a position's role from deletion and serializes right edits with registration", async () => {
    const catalog = (
      await http()
        .post('/api/v1/hr/positions')
        .set(bearer(admin))
        .send(body('Concurrent position', '1500000', ['catalog.products.manage']))
        .expect(201)
    ).body as PositionJson;
    const refusal = await http()
      .delete(`/api/v1/roles/${catalog.roleId}`)
      .set(bearer(admin))
      .expect(409);
    expect(refusal.body).toMatchObject({
      code: 'ROLE_NAMED_ON_RECORDS',
      params: { entity: 'hr_position' },
    });
    const [, registered] = await Promise.all([
      http()
        .put(`/api/v1/hr/positions/${catalog.id}`)
        .set(bearer(admin))
        .send(body(catalog.name, '1500000', ['sales.orders.read'], true))
        .expect(200),
      http()
        .post('/api/v1/hr/staff')
        .set(bearer(admin))
        .set(idempotency())
        .send({ ...card('88110106', catalog.id), password: 'Position-2026' })
        .expect(201),
    ]);
    const id = (registered.body as { userId: number }).userId;
    expect(await rolesOf(id)).toEqual([adminRole, catalog.roleId].sort((a, b) => a - b));
  });
});
