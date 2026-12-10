import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { Decimal } from '@tugeel/shared/money';
import { FIN_DB, type FinDb, reconcileBooks } from '../../src/finance-core';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import {
  costReceiptAsTyped,
  expectReconciled,
  inventoryApi,
  postReceipt,
  type WarehouseJson,
} from '../harness/inventory';
import { partnersApi } from '../harness/partners';

interface LineJson {
  id: number;
  productId: number;
  warehouseId: number;
  enteredQty: string;
  unitPrice: string | null;
  amount: string | null;
  lastReceiptPrice: string | null;
  createdById: number | null;
  createdByName: string | null;
  createdAt: string;
}
interface ReturnJson {
  id: number;
  number: string | null;
  status: string;
  supplierName: string;
  warehouseId: number;
  note: string | null;
  total: string;
  createdByName: string | null;
  postedByName: string | null;
  lines: LineJson[];
}
interface ContextJson {
  locations: { id: number; name: string }[];
  locationId: number | null;
  mayEnter: boolean;
  mayApprove: boolean;
}

/**
 * «Нийлүүлэгчийн буцаалт» (ADR-0328): a seller and a keeper each put goods from their own
 * location on one return being recorded, at the supplier's last receipt price; the floor
 * organiser changes a price and approves it although one location is outside their scope; the
 * stock leaves from each line's location and the supplier's payable falls. Synthetic data only.
 */
describe('supplier returns', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let seller: string;
  let sellerId: number;
  let keeper: string;
  let organiser: string;
  let driver: string;
  let wh1: WarehouseJson;
  let wh2: WarehouseJson;
  let juice: ProductJson;
  let milk: ProductJson;
  let supplierId: number;
  const http = () => request(app.getHttpServer());

  const context = async (token: string) =>
    (await http().get('/api/v1/supplier-returns/context').set(bearer(token)).expect(200))
      .body as ContextJson;
  const setLocation = (token: string, warehouseId: number) =>
    http().put('/api/v1/supplier-returns/location').set(bearer(token)).send({ warehouseId });
  const addLine = (token: string, id: number, productUnitId: number, enteredQty: string) =>
    http()
      .post(`/api/v1/supplier-returns/${id}/lines`)
      .set(bearer(token))
      .send({ productUnitId, enteredQty });
  const onHand = async (warehouseId: number, productId: number) =>
    (
      await sql.query<{ on_hand: string }>(
        'SELECT on_hand FROM warehouse_stock WHERE warehouse_id = $1 AND product_id = $2',
        [warehouseId, productId],
      )
    ).rows[0]?.on_hand;

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    wh1 = await inventory.warehouse('SR1');
    wh2 = await inventory.warehouse('SR2');
    const sellerUser = await seedUser(app, { roles: ['SELLER'], warehouseIds: [wh1.id] });
    sellerId = sellerUser.id;
    seller = (await login(app, sellerUser)).accessToken;
    keeper = (
      await login(app, await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [wh2.id] }))
    ).accessToken;
    organiser = (
      await login(app, await seedUser(app, { roles: ['FLOOR_ORGANIZER'], warehouseIds: [wh1.id] }))
    ).accessToken;
    driver = (await login(app, await seedUser(app, { roles: ['DRIVER'] }))).accessToken;
    supplierId = (await partnersApi(app, admin).supplier({ name: 'Буцаалт ХХК СР' })).id;
    const catalog = catalogApi(app, admin);
    const category = await catalog.category('Ундаа СР');
    juice = await catalog.product({
      sku: '8901',
      name: 'Жүүс СР',
      categoryId: category,
      baseUomId: await catalog.uomId('PCS'),
      units: [{ uomId: await catalog.uomId('BOX'), factorToBase: '6' }],
    });
    milk = await catalog.product({
      sku: '8902',
      name: 'Сүү СР',
      categoryId: category,
      baseUomId: await catalog.uomId('PCS'),
    });
    await inventory.setHome(juice.id, wh1.id);
    await inventory.setHome(milk.id, wh2.id);
    // 12 juices at 1,500 into SR1 and 10 milks at 800 into SR2 from the supplier.
    for (const line of [
      { product: juice, warehouseId: wh1.id, qty: '12', amount: '18000' },
      { product: milk, warehouseId: wh2.id, qty: '10', amount: '8000' },
    ]) {
      const receipt = await http()
        .post('/api/v1/receipts')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          supplierId,
          lines: [
            {
              productUnitId: unitOf(line.product, 'PCS').id,
              enteredQty: line.qty,
              docAmount: line.amount,
            },
          ],
        })
        .expect(201);
      await postReceipt(app, admin, (receipt.body as { id: number }).id);
      await costReceiptAsTyped(app, admin, (receipt.body as { id: number }).id);
    }
  });
  afterAll(async () => {
    expect(
      (await reconcileBooks(app.get<FinDb>(FIN_DB), 'MANUAL')).every((run) => run.status === 'OK'),
    ).toBe(true);
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  it('opens the menu by the right and keeps each person’s location', async () => {
    await http().get('/api/v1/supplier-returns/context').set(bearer(driver)).expect(403);
    expect(await context(seller)).toEqual({
      locations: [{ id: wh1.id, name: wh1.name }],
      locationId: null,
      mayEnter: true,
      mayApprove: false,
    });
    // No location yet: nothing can be made.
    expect(
      (
        await http()
          .post('/api/v1/supplier-returns')
          .set(bearer(seller))
          .set(idempotency())
          .send({ supplierId })
          .expect(422)
      ).body,
    ).toMatchObject({ code: 'SUPPLIER_RETURN_NO_LOCATION' });
    // Only a location in the person's own scope.
    await setLocation(seller, wh2.id).expect(403);
    expect((await setLocation(seller, wh1.id).expect(200)).body).toMatchObject({
      locationId: wh1.id,
    });
    await setLocation(keeper, wh2.id).expect(200);
    await setLocation(organiser, wh1.id).expect(200);
    expect((await context(organiser)).mayApprove).toBe(true);
  });

  it('lets a seller and a keeper fill one return, each from their own location', async () => {
    const made = (
      await http()
        .post('/api/v1/supplier-returns')
        .set(bearer(seller))
        .set(idempotency())
        .send({ supplierId, note: 'Хугацаа дөхсөн' })
        .expect(201)
    ).body as ReturnJson;
    expect(made).toMatchObject({
      status: 'DRAFT',
      supplierName: 'Буцаалт ХХК СР',
      warehouseId: wh1.id,
      note: 'Хугацаа дөхсөн',
      total: '0.00',
      createdByName: 'Тест хэрэглэгч',
    });

    // The starting price: the supplier's last receipt price of the unit chosen.
    expect(
      (
        await http()
          .get(`/api/v1/supplier-returns/${made.id}/price`)
          .query({ productUnitId: unitOf(juice, 'BOX').id })
          .set(bearer(seller))
          .expect(200)
      ).body,
    ).toEqual({ unitPrice: '9000.00' });

    const first = (await addLine(seller, made.id, unitOf(juice, 'PCS').id, '2').expect(201))
      .body as ReturnJson;
    expect(first.lines[0]).toMatchObject({
      warehouseId: wh1.id,
      unitPrice: '1500.00',
      amount: '3000.00',
      createdById: sellerId,
      createdByName: 'Тест хэрэглэгч',
    });

    // The keeper finds it among the open returns and adds from SR2; the same product may come
    // twice from different people.
    const open = (
      await http()
        .get('/api/v1/supplier-returns')
        .query({ filter: 'OPEN' })
        .set(bearer(keeper))
        .expect(200)
    ).body as { data: { id: number; lineCount: number; total: string }[] };
    expect(open.data.find((row) => row.id === made.id)).toMatchObject({
      lineCount: 1,
      total: '3000.00',
    });
    await addLine(keeper, made.id, unitOf(milk, 'PCS').id, '3').expect(201);
    const both = (await addLine(keeper, made.id, unitOf(juice, 'PCS').id, '1').expect(201))
      .body as ReturnJson;
    expect(both.lines.map((line) => [line.productId, line.warehouseId])).toEqual([
      [juice.id, wh1.id],
      [milk.id, wh2.id],
      [juice.id, wh2.id],
    ]);
    expect(both.total).toBe('6900.00');
    const milkLine = both.lines[1];
    const keeperJuice = both.lines[2];
    if (!milkLine || !keeperJuice) throw new Error('three lines');

    // Only the approver changes a price or another person's line, and approves.
    await http()
      .patch(`/api/v1/supplier-returns/lines/${milkLine.id}`)
      .set(bearer(seller))
      .send({ enteredQty: '1' })
      .expect(403);
    await http()
      .patch(`/api/v1/supplier-returns/lines/${milkLine.id}`)
      .set(bearer(keeper))
      .send({ unitPrice: '900' })
      .expect(403);
    await http()
      .post(`/api/v1/supplier-returns/${made.id}/approve`)
      .set(bearer(seller))
      .set(idempotency())
      .expect(403);
    // A maker takes their own line away; the keeper's second juice goes.
    await http()
      .delete(`/api/v1/supplier-returns/lines/${keeperJuice.id}`)
      .set(bearer(keeper))
      .expect(200);

    const priced = (
      await http()
        .patch(`/api/v1/supplier-returns/lines/${milkLine.id}`)
        .set(bearer(organiser))
        .send({ enteredQty: '4', unitPrice: '850' })
        .expect(200)
    ).body as ReturnJson;
    expect(priced.lines[1]).toMatchObject({
      enteredQty: '4',
      unitPrice: '850.00',
      amount: '3400.00',
    });

    // The organiser approves although SR2 is outside their scope: every location's part leaves.
    const approved = (
      await http()
        .post(`/api/v1/supplier-returns/${made.id}/approve`)
        .set(bearer(organiser))
        .set(idempotency())
        .expect(200)
    ).body as ReturnJson;
    expect(approved.status).toBe('POSTED');
    expect(approved.number).toMatch(/^GI-/);
    expect(approved.postedByName).toBe('Тест хэрэглэгч');
    expect(await onHand(wh1.id, juice.id)).toBe('10.000');
    expect(await onHand(wh2.id, milk.id)).toBe('6.000');
    // The supplier's credit: one booking per location, payable down by the return prices.
    const ap = await sql.query<{ amount: string }>(
      `SELECT coalesce(sum(l.debit) - sum(l.credit), 0)::text AS amount
         FROM fin.documents d
         JOIN fin.journal_entries e ON e.company_id = d.company_id AND e.document_id = d.id
         JOIN fin.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
         JOIN fin.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
        WHERE d.source_doc_type = 'SUPPLIER_RETURN' AND d.source_doc_id LIKE $1
          AND a.code = '310101'`,
      [`${made.id}:%`],
    );
    expect(ap.rows[0]?.amount).toBe('6400.00');

    // Posted: no more lines.
    await addLine(seller, made.id, unitOf(juice, 'PCS').id, '1').expect(409);
  });

  it('finishes a return sent the old way, its missing prices taken at the approval', async () => {
    const made = (
      await http()
        .post('/api/v1/supplier-returns')
        .set(bearer(seller))
        .set(idempotency())
        .send({ supplierId })
        .expect(201)
    ).body as ReturnJson;
    const added = (await addLine(seller, made.id, unitOf(juice, 'PCS').id, '3').expect(201))
      .body as ReturnJson;
    const line = added.lines[0];
    if (!line) throw new Error('one line');
    // Before ADR-0305 a line had no price, and «Зарлага» sent it (SENT, no number yet).
    await sql.query(
      'UPDATE goods_issue_lines SET return_unit_price = NULL, return_amount = NULL WHERE id = $1',
      [line.id],
    );
    await http()
      .post(`/api/v1/issues/${made.id}/send`)
      .set(bearer(admin))
      .set(idempotency())
      .expect(200);
    await sql.query(
      'UPDATE goods_issue_lines SET return_unit_price = NULL, return_amount = NULL WHERE id = $1',
      [line.id],
    );
    const sent = (
      await http().get(`/api/v1/supplier-returns/${made.id}`).set(bearer(organiser)).expect(200)
    ).body as ReturnJson;
    expect(sent).toMatchObject({ status: 'SENT', number: null, total: '0.00' });

    // The approver still changes it and approves it; the price comes from the last receipt.
    await http()
      .patch(`/api/v1/supplier-returns/lines/${line.id}`)
      .set(bearer(organiser))
      .send({ enteredQty: '2' })
      .expect(200);
    const approved = (
      await http()
        .post(`/api/v1/supplier-returns/${made.id}/approve`)
        .set(bearer(organiser))
        .set(idempotency())
        .expect(200)
    ).body as ReturnJson;
    expect(approved).toMatchObject({ status: 'POSTED', total: '3000.00' });
    expect(approved.lines[0]).toMatchObject({ enteredQty: '2', unitPrice: '1500.00' });
  });

  it('lets the approver edit an approved return in place, the credit following (ADR-0335)', async () => {
    const made = (
      await http()
        .post('/api/v1/supplier-returns')
        .set(bearer(seller))
        .set(idempotency())
        .send({ supplierId })
        .expect(201)
    ).body as ReturnJson;
    await addLine(seller, made.id, unitOf(juice, 'PCS').id, '2').expect(201);
    await addLine(keeper, made.id, unitOf(milk, 'PCS').id, '3').expect(201);
    const approved = (
      await http()
        .post(`/api/v1/supplier-returns/${made.id}/approve`)
        .set(bearer(organiser))
        .set(idempotency())
        .expect(200)
    ).body as ReturnJson;
    const milkLine = approved.lines.find((line) => line.productId === milk.id);
    if (!milkLine) throw new Error('a milk line');
    const juiceBefore = new Decimal((await onHand(wh1.id, juice.id)) ?? 0);
    const milkBefore = new Decimal((await onHand(wh2.id, milk.id)) ?? 0);
    const credit = async () =>
      (
        await sql.query<{ amount: string }>(
          `SELECT coalesce(sum(l.debit) - sum(l.credit), 0)::text AS amount
             FROM fin.documents d
             JOIN fin.journal_entries e ON e.company_id = d.company_id AND e.document_id = d.id
             JOIN fin.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
             JOIN fin.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
            WHERE d.source_doc_type = 'SUPPLIER_RETURN' AND d.source_doc_id LIKE $1
              AND a.code = '310101'`,
          [`${made.id}:%`],
        )
      ).rows[0]?.amount;
    expect(await credit()).toBe('5400.00');

    // Milk 3 → 2 at 900, the seller's two juices out, one juice in at the last receipt price.
    const body = {
      lines: [
        {
          lineId: milkLine.id,
          productUnitId: unitOf(milk, 'PCS').id,
          warehouseId: wh2.id,
          enteredQty: '2',
          returnUnitPrice: '900',
        },
        { productUnitId: unitOf(juice, 'PCS').id, warehouseId: wh1.id, enteredQty: '1' },
      ],
    };
    await http()
      .post(`/api/v1/supplier-returns/${made.id}/revise`)
      .set(bearer(seller))
      .set(idempotency())
      .send(body)
      .expect(403);
    const edited = (
      await http()
        .post(`/api/v1/supplier-returns/${made.id}/revise`)
        .set(bearer(organiser))
        .set(idempotency())
        .send(body)
        .expect(200)
    ).body as ReturnJson & { revisions: { changes: { kind: string }[] }[] };
    expect(edited).toMatchObject({ status: 'POSTED', number: approved.number, total: '3300.00' });
    expect(edited.revisions[0]?.changes.map((change) => change.kind).sort()).toEqual([
      'ADDED',
      'CHANGED',
      'REMOVED',
    ]);
    expect(new Decimal((await onHand(wh1.id, juice.id)) ?? 0).minus(juiceBefore).toFixed(3)).toBe(
      '1.000',
    );
    expect(new Decimal((await onHand(wh2.id, milk.id)) ?? 0).minus(milkBefore).toFixed(3)).toBe(
      '1.000',
    );
    expect(await credit()).toBe('3300.00');

    // A second edit of the same part books its third revision.
    const juiceLine = edited.lines.find((line) => line.productId === juice.id);
    const milkNow = edited.lines.find((line) => line.productId === milk.id);
    if (!juiceLine || !milkNow) throw new Error('two lines');
    const second = (
      await http()
        .post(`/api/v1/supplier-returns/${made.id}/revise`)
        .set(bearer(organiser))
        .set(idempotency())
        .send({
          lines: [
            {
              lineId: milkNow.id,
              productUnitId: unitOf(milk, 'PCS').id,
              warehouseId: wh2.id,
              enteredQty: '2',
            },
            {
              lineId: juiceLine.id,
              productUnitId: unitOf(juice, 'PCS').id,
              warehouseId: wh1.id,
              enteredQty: '1',
              returnUnitPrice: '1400',
            },
          ],
        })
        .expect(200)
    ).body as ReturnJson & { revisions: unknown[] };
    expect(second.total).toBe('3200.00');
    expect(second.revisions).toHaveLength(2);
    expect(await credit()).toBe('3200.00');
    const parts = await sql.query<{ warehouse_id: string; book_revision: number }>(
      `SELECT warehouse_id::text, book_revision FROM goods_issue_confirmations
        WHERE issue_id = $1 ORDER BY warehouse_id`,
      [made.id],
    );
    expect(parts.rows.map((row) => row.book_revision)).toEqual([3, 2]);
  });

  it('lets the maker cancel an own return nobody else added to', async () => {
    const made = (
      await http()
        .post('/api/v1/supplier-returns')
        .set(bearer(seller))
        .set(idempotency())
        .send({ supplierId })
        .expect(201)
    ).body as ReturnJson;
    await addLine(keeper, made.id, unitOf(milk, 'PCS').id, '1').expect(201);
    await http().post(`/api/v1/supplier-returns/${made.id}/cancel`).set(bearer(seller)).expect(403);
    expect(
      (
        await http()
          .post(`/api/v1/supplier-returns/${made.id}/cancel`)
          .set(bearer(organiser))
          .expect(200)
      ).body,
    ).toMatchObject({ status: 'CANCELLED' });
  });
});
