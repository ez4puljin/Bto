import type { NestExpressApplication } from '@nestjs/platform-express';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { productUnits } from '../../src/modules/catalog/schema';
import { BASE_UNIT_FREE_TABLES } from '../../src/modules/catalog/services/product-base-unit.service';
import { createHttpApp } from '../harness/apps';
import { catalogApi, unitOf } from '../harness/catalog';
import { bearer, customRoleUser, login, seedUser } from '../harness/identity';

describe('the base unit takes another unit of measure (ADR-0319)', () => {
  let app: NestExpressApplication;
  let db: Db;
  let admin: string;
  let editor: string;
  let pcs: number;
  let block: number;
  let box: number;
  let kg: number;
  let category: number;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createHttpApp();
    db = app.get<Db>(DB);
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    // Edits products, without the right over products that have documents.
    editor = await customRoleUser(app, admin, ['catalog.products.manage']);
    const api = catalogApi(app, admin);
    pcs = await api.uomId('PCS');
    block = await api.uomId('BLOCK');
    box = await api.uomId('BOX');
    kg = await api.uomId('KG');
    category = await api.category('Суурь нэгжийн тест');
  });
  afterAll(async () => {
    await app.close();
  });

  const product = (name: string, baseUomId: number, boxFactor?: string) =>
    catalogApi(app, admin).product({
      name: `Мах ${name}`,
      categoryId: category,
      baseUomId,
      weightKg: '0.722',
      ...(boxFactor ? { units: [{ uomId: box, factorToBase: boxFactor }] } : {}),
    });
  const change = (token: string, productId: number, uomId: number) =>
    http().post(`/api/v1/products/${productId}/base-unit`).set(bearer(token)).send({ uomId });
  const inUse = async (productId: number) =>
    (
      (await http().get(`/api/v1/products/${productId}/base-unit`).set(bearer(admin)).expect(200))
        .body as { inUse: boolean }
    ).inUse;
  /** A lot is the smallest row that names a product outside its own description. */
  const use = (productId: number) =>
    db.execute(sql`INSERT INTO lots (product_id, lot_no) VALUES (${productId}, 'L-1')`);

  it('changes a product nothing names, for whoever edits products', async () => {
    const pork = await product('нэг', pcs, '12');
    expect(await inUse(pork.id)).toBe(false);
    const changed = await change(editor, pork.id, kg).expect(200);
    expect(changed.body).toMatchObject({ uomId: kg, isBase: true });
    const after = await catalogApi(app, admin).get(pork.id);
    // The same row, so prices, barcodes and the box keep pointing at it; a kilogram weighs one.
    expect(unitOf(after, 'KG')).toMatchObject({ id: unitOf(pork, 'PCS').id, isBase: true });
    expect(unitOf(after, 'BOX')).toMatchObject({ factorToBase: '12' });
    expect(String(after.weightKg)).toMatch(/^1(\.0+)?$/);
    // And back: a product counted in pieces again.
    await change(editor, pork.id, pcs).expect(200);
  });

  it('refuses the same unit, a box, a unit the product has, and packs that would break', async () => {
    const pork = await product('хоёр', kg, '2.5');
    expect((await change(admin, pork.id, kg).expect(422)).body).toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    await change(admin, pork.id, box).expect(422);
    // 2.5 kg in a box is no whole number of pieces.
    expect((await change(admin, pork.id, pcs).expect(422)).body).toMatchObject({
      code: 'UNIT_FACTOR_INEXACT',
    });
    await change(admin, 999_999, kg).expect(404);
    await change(admin, pork.id, 999_999).expect(422);
    const blocks = await product('гурав', pcs);
    await http()
      .post(`/api/v1/products/${blocks.id}/units`)
      .set(bearer(admin))
      .send({ uomId: block, factorToBase: '6' })
      .expect(201);
    await change(admin, blocks.id, block).expect(422);
  });

  it('leaves a product with documents to the base unit right, numbers untouched', async () => {
    const pork = await product('дөрөв', pcs);
    await use(pork.id);
    expect(await inUse(pork.id)).toBe(true);
    const refused = await change(editor, pork.id, kg).expect(409);
    expect(refused.body).toMatchObject({ code: 'UNIT_BASE_IN_USE', params: { table: 'lots' } });
    await change(admin, pork.id, kg).expect(200);
    expect(unitOf(await catalogApi(app, admin).get(pork.id), 'KG')).toMatchObject({
      isBase: true,
    });
    // Its quantities may now have decimals: no way back to a unit counted whole.
    const back = await change(admin, pork.id, pcs).expect(409);
    expect(back.body).toMatchObject({ code: 'UNIT_BASE_WHOLE_ONLY' });
  });

  it('keeps every other change of a unit refused by the database', async () => {
    const pork = await product('тав', pcs, '10');
    const boxUnit = unitOf(pork, 'BOX');
    // Without the service's setting no unit of measure changes, the base unit's neither.
    await expect(
      db.update(productUnits).set({ uomId: kg }).where(eq(productUnits.productId, pork.id)),
    ).rejects.toThrow();
    // With it, only the base unit's does.
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('tugeel.base_uom_change', 'on', true)`);
        await tx.update(productUnits).set({ uomId: block }).where(eq(productUnits.id, boxUnit.id));
      }),
    ).rejects.toThrow();
  });

  it('names only real tables as free of use', async () => {
    const tables = await db.execute<{ name: string }>(
      sql`SELECT tablename::text AS name FROM pg_tables WHERE schemaname = 'public'`,
    );
    const known = new Set(tables.rows.map((row) => row.name));
    // «unit_prices» and the like: a table dropped since is taken off the list.
    expect(BASE_UNIT_FREE_TABLES.filter((name) => !known.has(name))).toEqual([]);
  });
});
