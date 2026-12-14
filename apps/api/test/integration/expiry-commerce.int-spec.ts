import type { NestExpressApplication } from '@nestjs/platform-express';
import type { ExpiryCommerceView, ExpiryMarkdownListRow } from '@tugeel/shared/expiry';
import { Decimal } from '@tugeel/shared/money';
import { businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { inTransaction } from '../../src/common/db/transaction';
import {
  EXPIRY_SALE_CONTEXTS,
  ExpiryCommerceService,
  type ExpirySaleInput,
  type ExpirySaleContexts,
} from '../../src/modules/expiry';
import { UserNamesService } from '../../src/modules/identity';
import { connectAs, createHttpApp, sqlStateOf } from '../harness/apps';
import { catalogApi, codeOf, idempotency, type ProductJson } from '../harness/catalog';
import { approveExpiry } from '../harness/expiry-commerce';
import { bearer, customRoleUser, login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi, staffContext } from '../harness/inventory';

/** Real receipt/expiry/payroll writes with a deterministic public context adapter. Actual POS and
 * wholesale posting are exercised separately by their integration suites. */
describe('expiry commerce: proven sold units only', () => {
  let app: NestExpressApplication,
    db: Db,
    sql: Client,
    admin: string,
    staff: string,
    adminId: number;
  let warehouseId: number,
    category: number,
    pcs: number,
    serial = 882000;
  let people: number[];
  const http = () => request(app.getHttpServer());
  // The till's ordinary (system) price; ADR-0356 counts the loss from it.
  let ordinary = new Decimal(150);
  const contexts: ExpirySaleContexts = {
    list: () =>
      Promise.resolve([{ warehouseId, channel: 'RETAIL', contextId: 456, name: 'Synthetic till' }]),
    quote: (_tx, _product, _context, override) =>
      Promise.resolve({
        unitPrice: (override ?? ordinary).toFixed(2),
        netUnitPrice: (override ?? ordinary).toFixed(2),
      }),
  };
  const product = async (): Promise<ProductJson> =>
    catalogApi(app, admin).product({
      sku: String(++serial),
      name: 'Synthetic expiry product',
      categoryId: category,
      baseUomId: pcs,
    });
  const fixture = async (
    extra: {
      qty?: string;
      costAmount?: string;
      unitPrice?: string | null;
      buyQty?: string;
      freeQty?: string;
      liableUserIds?: number[];
      chargeEmployees?: boolean;
      freeGoods?: boolean;
      purchaseDiscount?: string;
      systemCost?: boolean;
      catalogUnitPrice?: string;
    } = {},
  ) => {
    const p = await product();
    const unit = p.units.find((row) => row.isBase);
    if (!unit) throw new Error('base unit missing');
    const result = await approveExpiry(app, admin, {
      productId: p.id,
      productUnitId: unit.id,
      receiptWarehouseId: warehouseId,
      warehouseId,
      channel: 'RETAIL',
      contextId: 456,
      liableUserIds: extra.freeGoods ? [] : people,
      ...extra,
    });
    const markdown = result.commerce.markdowns[0];
    if (!markdown) throw new Error('approval missing');
    return { ...result, product: p, markdown };
  };
  const sale = (
    f: Awaited<ReturnType<typeof fixture>>,
    id: string,
    qty = '1',
  ): ExpirySaleInput => ({
    barcode: f.markdown.barcode,
    sourceKind: 'POS',
    saleId: id,
    lineId: '1',
    productId: f.product.id,
    productUnitId: f.markdown.productUnitId,
    warehouseId,
    channel: 'RETAIL',
    contextId: 456,
    qtyBase: new Decimal(qty),
    grossAmount: new Decimal(f.markdown.unitPrice).mul(qty),
    revenueAmount: new Decimal(f.markdown.unitPrice).mul(qty),
    soldAt: new Date(),
  });
  const record = (input: ExpirySaleInput) =>
    inTransaction(db, (tx) =>
      app.get(ExpiryCommerceService).recordSaleInTx(tx, staffContext(adminId, 'ADMIN'), input),
    );
  const detail = async (id: number) =>
    (await http().get(`/api/v1/expiry/items/${id}/commerce`).set(bearer(admin)).expect(200))
      .body as ExpiryCommerceView;
  beforeAll(async () => {
    app = await createHttpApp({
      override: (builder) => builder.overrideProvider(EXPIRY_SALE_CONTEXTS).useValue(contexts),
    });
    db = app.get<Db>(DB);
    sql = await connectAs('app');
    const user = await seedUser(app, { roles: ['ADMIN'] });
    adminId = user.id;
    admin = (await login(app, user)).accessToken;
    staff = (await login(app, await seedUser(app))).accessToken;
    people = [(await seedUser(app)).id, (await seedUser(app)).id].sort((a, b) => a - b);
    warehouseId = (await inventoryApi(app, admin).warehouse('EXPC')).id;
    category = await catalogApi(app, admin).category('Synthetic expiry');
    pcs = await catalogApi(app, admin).uomId('PCS');
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  it('counts the loss from the catalogue unit price, never from cost (ADR-0358 #4)', async () => {
    // Received at 100 a piece; the catalogue unit price is 150 and the markdown sells at 50.
    const f = await fixture({ systemCost: true, unitPrice: '50' });
    expect(f.commerce.source).toBeNull();
    expect(f.markdown.receiptLineId).toBeNull();
    expect(f.markdown.lossBasis).toBe('UNIT_PRICE');
    expect(f.markdown.lossUnitPrice).toBe('150');
    expect(new Decimal(f.markdown.accountingUnitCost).toFixed(2)).toBe('150.00');
    await record(sale(f, 'system-cost-sale', '2'));
    const row = (
      await sql.query<{ loss_amount: string; cost_amount: string }>(
        'SELECT loss_amount::text,cost_amount::text FROM expiry_sale_allocations WHERE sale_id=$1',
        ['system-cost-sale'],
      )
    ).rows[0];
    // 2 × 150 at the catalogue unit price less the 2 × 50 actually charged.
    expect(row).toEqual({ cost_amount: '300.00', loss_amount: '200.00' });
    const after = await detail(f.itemId);
    expect(after.markdowns[0]).toMatchObject({ qtySold: '2', receiptLineId: null });
    // The database refuses a system-cost approval that claims a receipt quantity of its own.
    const [first] = (
      await sql.query<{ id: string }>('SELECT id::text FROM expiry_markdowns WHERE item_id=$1', [
        f.itemId,
      ])
    ).rows;
    expect(first).toBeDefined();
    await expect(
      sql.query(
        `INSERT INTO expiry_markdowns (item_id,revision,product_id,expiry_date,product_unit_id,
           costing_version,receipt_qty_base,accounting_amount,warehouse_id,channel,context_id,
           qty_budget,unit_price,liable_users)
         SELECT item_id,99,product_id,expiry_date,product_unit_id,1,5,1,warehouse_id,channel,
           context_id,1,unit_price,'[]'::jsonb FROM expiry_markdowns WHERE id=$1`,
        [first?.id],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('publishes an ordinary-price bonus without a payroll month or liable people when explicitly unchecked', async () => {
    const f = await fixture({
      systemCost: true,
      chargeEmployees: false,
      liableUserIds: [],
      unitPrice: null,
      buyQty: '2',
      freeQty: '1',
    });
    expect(f.markdown).toMatchObject({
      priceMode: 'ORDINARY',
      chargeEmployees: false,
      payrollMonth: null,
      liableUserIds: [],
    });
  });

  it('requires staff and a month when checked, even for an above-cost approval', async () => {
    const f = await fixture({ systemCost: true, chargeEmployees: false, liableUserIds: [] });
    expect(f.markdown).toMatchObject({ chargeEmployees: false, payrollMonth: null });
    await http()
      .post(`/api/v1/expiry/markdowns/${f.markdown.id}/stop`)
      .set(bearer(admin))
      .set(idempotency())
      .expect(201);
    const publish = async (payrollMonth?: string) => {
      const basis = await detail(f.itemId);
      return http()
        .post(`/api/v1/expiry/items/${f.itemId}/markdowns`)
        .set(bearer(admin))
        .set(idempotency())
        .send({
          expectedVersion: basis.itemVersion,
          expectedSourceVersion: basis.sourceVersion,
          expectedLiabilityFingerprint: basis.liabilityFingerprint,
          warehouseId,
          contextId: 456,
          channel: 'RETAIL',
          qtyBase: '10',
          unitPrice: '150',
          chargeEmployees: true,
          payrollMonth,
        });
    };
    const month = businessDate().slice(0, 7);
    expect((await publish(month)).status).toBe(422);
    await http()
      .put(`/api/v1/expiry/items/${f.itemId}/liability`)
      .set(bearer(admin))
      .send({ type: 'SPECIFIC', roleIds: [], userIds: people })
      .expect(200);
    expect((await publish()).status).toBe(422);
    expect((await publish(month)).status).toBe(201);
    expect((await detail(f.itemId)).markdowns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          chargeEmployees: true,
          payrollMonth: month,
          liableUserIds: people,
        }),
        expect.objectContaining({ chargeEmployees: false, payrollMonth: null, liableUserIds: [] }),
      ]),
    );
  });

  it.each([false, true])(
    'preserves POS loss and cumulative return rounding with chargeEmployees=%s',
    async (chargeEmployees) => {
      // ADR-0358 #4: catalogue unit price 1 less 0.67 charged, × 3: a loss of 0.99.
      const f = await fixture({
        qty: '3',
        costAmount: '1',
        unitPrice: '0.67',
        chargeEmployees,
        catalogUnitPrice: '1',
      });
      expect(f.markdown).toMatchObject({
        chargeEmployees,
        liableUserIds: chargeEmployees ? people : [],
        payrollMonth: chargeEmployees ? businessDate().slice(0, 7) : null,
      });
      const saleId = `toggle-${chargeEmployees}`;
      const input = sale(f, saleId, '3');
      const original = await record(input);
      expect(original.allocated).toBe(true);
      expect(await record(input)).toEqual(original);
      expect((await detail(f.itemId)).markdowns[0]?.qtyAvailable).toBe('0');
      const loss = await sql.query<{ loss: string; shares: number }>(
        'SELECT loss_amount::text AS loss, jsonb_array_length(shares) AS shares FROM expiry_sale_allocations WHERE id=$1',
        [original.allocationId],
      );
      expect(loss.rows).toEqual([{ loss: '0.99', shares: chargeEmployees ? people.length : 0 }]);
      const payroll = async () =>
        (
          await sql.query<{ total: string | null }>(
            'SELECT sum(amount)::text AS total FROM payroll_source_deductions WHERE source_key LIKE $1',
            [`%${saleId}%`],
          )
        ).rows[0]?.total;
      expect(await payroll()).toBe(chargeEmployees ? '0.99' : null);
      if (!chargeEmployees) {
        // Check the immediate return guard before the deferred sold-balance trigger can run.
        await sql.query('BEGIN');
        try {
          await expect(
            sql.query(
              `INSERT INTO expiry_return_allocations(sale_allocation_id,source_key,qty_base,loss_amount,shares,returned_at)
               VALUES($1,'wrong-company-loss',1,0,'[]'::jsonb,now())`,
              [original.allocationId],
            ),
          ).rejects.toMatchObject({ code: '23514' });
        } finally {
          await sql.query('ROLLBACK');
        }
      }
      for (let i = 0; i < 3; i++) {
        const refund = {
          sourceKind: 'POS' as const,
          saleId,
          lineId: '1',
          returnId: `${saleId}-return-${i}`,
          returnLineId: '1',
          qtyBase: new Decimal(1),
          returnedAt: new Date(),
        };
        const reverse = () =>
          inTransaction(db, (tx) =>
            app
              .get(ExpiryCommerceService)
              .recordReturnInTx(tx, staffContext(adminId, 'ADMIN'), refund),
          );
        await reverse();
        await reverse();
        expect((await detail(f.itemId)).markdowns[0]).toMatchObject({
          qtySold: String(2 - i),
          qtyAvailable: String(i + 1),
        });
      }
      const returns = await sql.query<{ loss: string; shares: number }>(
        'SELECT loss_amount::text AS loss, jsonb_array_length(shares) AS shares FROM expiry_return_allocations WHERE sale_allocation_id=$1 ORDER BY id',
        [original.allocationId],
      );
      expect(returns.rows).toHaveLength(3);
      for (const row of returns.rows) expect(row.shares).toBe(chargeEmployees ? people.length : 0);
      expect(returns.rows.reduce((sum, row) => sum.plus(row.loss), new Decimal(0)).toFixed(2)).toBe(
        '0.99',
      );
      if (!chargeEmployees)
        expect(returns.rows.map((row) => row.loss)).toEqual(['0.33', '0.33', '0.33']);
      expect(await payroll()).toBe(chargeEmployees ? '0.00' : null);
    },
  );

  it('pages authoritative item sales and returns without leaking costs or inventing refunds', async () => {
    const f = await fixture();
    const at = new Date();
    await record({ ...sale(f, 'history-sale', '2'), soldAt: at });
    await record({ ...sale(f, 'history-sale-next'), soldAt: at });
    await inTransaction(db, (tx) =>
      app.get(ExpiryCommerceService).recordReturnInTx(tx, staffContext(adminId, 'ADMIN'), {
        sourceKind: 'POS',
        saleId: 'history-sale',
        lineId: '1',
        returnId: 'history-return',
        returnLineId: '1',
        qtyBase: new Decimal(1),
        returnedAt: at,
      }),
    );
    // A different expiry record for exactly the same SKU must not appear here.
    const other = await approveExpiry(app, admin, {
      productId: f.product.id,
      productUnitId: f.markdown.productUnitId,
      receiptWarehouseId: warehouseId,
      warehouseId,
      channel: 'RETAIL',
      contextId: 456,
      liableUserIds: people,
    });
    await record({ ...sale(f, 'other-item'), barcode: other.commerce.markdowns[0]!.barcode });
    await record({ ...sale(f, 'history-unallocated', '100'), soldAt: at });
    const path = `/api/v1/expiry/items/${f.itemId}/sales-history`;
    await http().get(path).set(bearer(staff)).expect(403);
    const reader = await customRoleUser(app, admin, ['inventory.costs.manage']);
    type Row = {
      id: number;
      kind: string;
      qtyBase: string;
      occurredAt: string;
      totalAmount: string | null;
      unitPrice: string | null;
      saleId: string;
    };
    const rows: Row[] = [];
    let cursor: string | null = null;
    let firstCursor = '';
    do {
      const response = await http()
        .get(path)
        .query({ limit: 1, ...(cursor ? { cursor } : {}) })
        .set(bearer(reader))
        .expect(200);
      const page = response.body as { data: Row[]; nextCursor: string | null };
      rows.push(...page.data);
      cursor = page.nextCursor;
      if (!firstCursor && cursor) firstCursor = cursor;
      expect(rows.length).toBeLessThanOrEqual(3);
    } while (cursor);
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((row) => `${row.kind}:${row.id}`)).size).toBe(3);
    expect(
      rows
        .filter((row) => row.kind === 'SALE')
        .map((row) => row.saleId)
        .sort(),
    ).toEqual(['history-sale', 'history-sale-next']);
    expect(rows.find((row) => row.kind === 'RETURN')).toMatchObject({
      qtyBase: '1.000',
      occurredAt: at.toISOString(),
      totalAmount: null,
      unitPrice: null,
    });
    expect(rows.find((row) => row.saleId === 'history-sale' && row.kind === 'SALE')).toMatchObject({
      qtyBase: '2.000',
      totalAmount: new Decimal(f.markdown.unitPrice).mul(2).toFixed(2),
      unitPrice: new Decimal(f.markdown.unitPrice).toFixed(4),
    });
    expect(JSON.stringify(rows)).not.toMatch(/accounting|lossAmount|liable|payroll|costAmount/);
    await http()
      .get(`/api/v1/expiry/items/${other.itemId}/sales-history`)
      .query({ cursor: firstCursor })
      .set(bearer(reader))
      .expect(422);
    for (const t of ['1', '2026-02-30T00:00:00.000000Z', '2026-11-27T25:00:00.000000Z']) {
      const malformed = Buffer.from(
        JSON.stringify({ item: f.itemId, t, k: 'SALE', i: 1 }),
      ).toString('base64url');
      await http().get(path).query({ cursor: malformed }).set(bearer(reader)).expect(422);
    }
    const empty = await fixture();
    expect(
      (
        await http()
          .get(`/api/v1/expiry/items/${empty.itemId}/sales-history`)
          .set(bearer(reader))
          .expect(200)
      ).body,
    ).toEqual({ data: [], nextCursor: null });
  });

  it('keeps acquisition/payroll data off ordinary shelf and cashier reads', async () => {
    const f = await fixture();
    await http().get(`/api/v1/expiry/items/${f.itemId}/commerce`).set(bearer(staff)).expect(403);
    await http()
      .get(`/api/v1/expiry/items/${f.itemId}/receipt-sources`)
      .set(bearer(staff))
      .expect(403);
    const ordinary = (
      await http().get(`/api/v1/expiry/items/${f.itemId}`).set(bearer(staff)).expect(200)
    ).body as Record<string, unknown>;
    expect(ordinary).not.toHaveProperty('source');
    expect(ordinary).not.toHaveProperty('accountingUnitCost');
    const snapshot = await app.get(ExpiryCommerceService).snapshots(db, { warehouseId });
    expect(JSON.stringify(snapshot)).not.toMatch(/accounting|liableUser|payrollMonth|receiptLine/);
    expect(f.commerce.source?.first).toMatchObject({
      qtyBase: '10',
      grossAmount: '1000',
      freeGoods: false,
    });
    expect(f.commerce.source?.current?.unitCost).toBe('100.00000000');
    const costOnly = await customRoleUser(app, admin, ['inventory.costs.manage']);
    const redacted = (
      await http()
        .get(`/api/v1/expiry/items/${f.itemId}/commerce`)
        .set(bearer(costOnly))
        .expect(200)
    ).body as ExpiryCommerceView;
    expect(redacted.liabilityFingerprint).toBeNull();
    expect(redacted.liableUsers).toEqual([]);
    expect(redacted.markdowns[0]).toMatchObject({ payrollMonth: null, liableUserIds: [] });
  });
  it('lists approvals beside the discount programs, loss and people only for their rights (ADR-0358 #1)', async () => {
    const f = await fixture({ systemCost: true, unitPrice: '50', chargeEmployees: true });
    const done = await fixture({ systemCost: true, unitPrice: '50', qty: '2' });
    await record(sale(f, 'markdown-list-sale', '2'));
    await record(sale(done, 'markdown-list-sold-out', '2'));
    type Page = { data: ExpiryMarkdownListRow[]; nextCursor: string | null };
    const list = async (token: string, query: Record<string, string> = {}) =>
      (await http().get('/api/v1/expiry/markdowns').query(query).set(bearer(token)).expect(200))
        .body as Page;
    const rowOf = (page: Page, id: number) => page.data.find((row) => row.id === id);
    const full = rowOf(await list(admin, { q: f.product.sku }), f.markdown.id);
    expect(full).toMatchObject({
      itemId: f.itemId,
      barcode: f.markdown.barcode,
      product: { id: f.product.id, sku: f.product.sku },
      contextName: 'Synthetic till',
      state: 'ACTIVE',
      unitPrice: '50',
      qtyBudget: '10',
      qtySold: '2',
      qtyAvailable: '8',
      // 2 × 150 at the catalogue unit price less the 2 × 50 charged.
      lossAmount: '200.00',
      lossBasis: 'UNIT_PRICE',
      lossUnitPrice: '150',
      discountPercent: null,
      chargeEmployees: true,
    });
    expect(full?.liableUsers.map((user) => user.id).sort((a, b) => a - b)).toEqual(people);
    // A cashier reads the offer, never the loss or who pays for it.
    const plain = rowOf(await list(staff, { q: f.product.sku }), f.markdown.id);
    expect(plain).toMatchObject({
      lossAmount: null,
      lossBasis: null,
      lossUnitPrice: null,
      chargeEmployees: null,
    });
    expect(plain?.liableUsers).toEqual([]);
    expect(rowOf(await list(admin, { state: 'SOLD_OUT' }), done.markdown.id)).toMatchObject({
      state: 'SOLD_OUT',
      qtyAvailable: '0',
    });
    expect(rowOf(await list(admin, { state: 'ACTIVE' }), done.markdown.id)).toBeUndefined();
    await http()
      .post(`/api/v1/expiry/markdowns/${f.markdown.id}/stop`)
      .set(bearer(admin))
      .set(idempotency())
      .expect(201);
    expect(rowOf(await list(admin, { state: 'STOPPED' }), f.markdown.id)?.state).toBe('STOPPED');
    expect(rowOf(await list(admin, { state: 'ACTIVE' }), f.markdown.id)).toBeUndefined();
    // Newest first, one page at a time; somebody else's cursor is refused.
    const first = await list(admin, { limit: '1' });
    expect(first.data).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const second = await list(admin, { limit: '1', cursor: first.nextCursor ?? '' });
    expect(second.data[0]?.id).toBeLessThan(first.data[0]?.id ?? 0);
    await http()
      .get('/api/v1/expiry/markdowns')
      .query({ cursor: 'not-a-cursor' })
      .set(bearer(admin))
      .expect(422);
    expect((await list(admin, { q: 'no product is called this' })).data).toEqual([]);
  });
  it('asks to check a record once its markdown sold every entered unit; a return or the archive clears it (ADR-0358 #2)', async () => {
    const f = await fixture({ qty: '2' });
    const item = async () =>
      (await http().get(`/api/v1/expiry/items/${f.itemId}`).set(bearer(admin)).expect(200))
        .body as { soldOutCheck?: boolean; qtyRemaining?: string };
    const inView = async () =>
      (
        (
          await http()
            .get('/api/v1/expiry/items')
            .query({ view: 'SOLD_OUT_CHECK', productId: String(f.product.id) })
            .set(bearer(admin))
            .expect(200)
        ).body as { data: { id: number }[] }
      ).data.map((row) => row.id);
    const counts = async () =>
      (await http().get('/api/v1/expiry/attention').set(bearer(admin)).expect(200)).body as {
        soldOut: number;
      };
    expect((await item()).soldOutCheck).toBe(false);
    const before = (await counts()).soldOut;
    await record(sale(f, 'sold-out-check', '2'));
    expect(await item()).toMatchObject({ soldOutCheck: true, qtyRemaining: '0' });
    expect(await inView()).toEqual([f.itemId]);
    expect((await counts()).soldOut).toBe(before + 1);
    await inTransaction(db, (tx) =>
      app.get(ExpiryCommerceService).recordReturnInTx(tx, staffContext(adminId, 'ADMIN'), {
        sourceKind: 'POS',
        saleId: 'sold-out-check',
        lineId: '1',
        returnId: 'sold-out-check-return',
        returnLineId: '1',
        qtyBase: new Decimal(1),
        returnedAt: new Date(),
      }),
    );
    expect((await item()).soldOutCheck).toBe(false);
    expect(await inView()).toEqual([]);
    await record(sale(f, 'sold-out-check-again', '1'));
    expect((await item()).soldOutCheck).toBe(true);
    await http()
      .put(`/api/v1/expiry/items/${f.itemId}/status`)
      .set(bearer(admin))
      .send({ status: 'ARCHIVED' })
      .expect(200);
    expect((await item()).soldOutCheck).toBe(false);
    expect(await inView()).toEqual([]);
  });

  it('does not charge on publication; finalized quantities and exact replay charge once', async () => {
    const f = await fixture();
    expect(f.markdown).toMatchObject({ chargeEmployees: null });
    expect(
      (
        await sql.query('SELECT id FROM payroll_source_deductions WHERE source_reference=$1', [
          `expiry:${f.itemId}/markdown:${f.markdown.id}`,
        ])
      ).rows,
    ).toHaveLength(0);
    const input = sale(f, 'once', '2');
    const first = await record(input);
    expect(first.allocated).toBe(true);
    expect(await record(input)).toEqual(first);
    expect(await codeOf(record({ ...input, revenueAmount: new Decimal(90) }))).toBe('CONFLICT');
    const obligations = (
      await sql.query<{ amount: string }>(
        'SELECT amount::text FROM payroll_source_deductions WHERE source_reference=$1 ORDER BY user_id',
        [`expiry:${f.itemId}/markdown:${f.markdown.id}`],
      )
    ).rows;
    // 2 × 150 system price less 2 × 50 charged, split between two people.
    expect(obligations.map((row) => row.amount)).toEqual(['100.00', '100.00']);
    expect((await detail(f.itemId)).markdowns[0]?.qtySold).toBe('2');
    const audit = (
      await sql.query<{ after: unknown }>(
        'SELECT "after" FROM audit_log WHERE entity IN ($1,$2,$3)',
        ['expiry_markdowns', 'expiry_sale_allocations', 'payroll_source_deductions'],
      )
    ).rows;
    expect(JSON.stringify(audit)).not.toMatch(/accountingAmount|costAmount|lossAmount|"amount"/);
  });
  it('freezes the unit price and employees when the till price and liability change later', async () => {
    const f = await fixture();
    expect(f.markdown.accountingUnitCost).toBe('150.00000000');
    await http()
      .put(`/api/v1/receipts/${f.receiptId}/costs`)
      .set(bearer(admin))
      .set(idempotency())
      .send({
        costingVersion: 1,
        noteTotalAmount: '1200',
        lines: [{ lineId: f.receiptLineId, amount: '1200' }],
      })
      .expect(200);
    await http()
      .put(`/api/v1/expiry/items/${f.itemId}/liability`)
      .set(bearer(admin))
      .send({ type: 'NONE', roleIds: [], userIds: [] })
      .expect(200);
    ordinary = new Decimal(200);
    const now = await detail(f.itemId);
    expect(now.markdowns[0]?.accountingUnitCost).toBe('150.00000000');
    await record(sale(f, 'frozen'));
    expect(
      (
        await sql.query<{ loss_amount: string }>(
          'SELECT loss_amount::text FROM expiry_sale_allocations WHERE markdown_id=$1',
          [f.markdown.id],
        )
      ).rows[0]?.loss_amount,
    ).toBe('100.00');
    ordinary = new Decimal(150);
    expect((await detail(f.itemId)).markdowns[0]?.liableUserIds).toEqual(people);
  });
  it('records over-budget offline sales durably without charge; replay and resolution stay explicit', async () => {
    const f = await fixture({ qty: '1', costAmount: '100' });
    await record(sale(f, 'last-proven'));
    const excess = sale(f, 'excess');
    const result = await record(excess);
    expect(result).toMatchObject({ allocated: false, reason: 'EXPIRY_BUDGET_EXCEEDED' });
    expect(await record(excess)).toEqual(result);
    const view = await detail(f.itemId);
    expect(view.exceptions).toHaveLength(1);
    expect(view.markdowns[0]?.qtySold).toBe('1');
    const exception = view.exceptions[0];
    if (!exception) throw new Error('exception missing');
    await http()
      .post(`/api/v1/expiry/sale-exceptions/${exception.id}/resolve`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ note: 'Physical source quantity was exhausted; no employee charge' })
      .expect(201);
    expect((await detail(f.itemId)).exceptions[0]?.resolvedAt).not.toBeNull();
    expect(await record(excess)).toEqual(result);
    expect(
      (await sql.query('SELECT id FROM expiry_sale_allocations WHERE sale_id=$1', ['excess'])).rows,
    ).toHaveLength(0);
  });
  it('uses the frozen unit price for sold quantity and reverses partial returns to the final original cent', async () => {
    const f = await fixture({
      qty: '3',
      costAmount: '1',
      unitPrice: '0.67',
      catalogUnitPrice: '1',
    });
    await record(sale(f, 'thirds', '3'));
    const original = (
      await sql.query<{ loss_amount: string; cost_amount: string }>(
        'SELECT loss_amount::text,cost_amount::text FROM expiry_sale_allocations WHERE sale_id=$1',
        ['thirds'],
      )
    ).rows[0];
    expect(original?.cost_amount).toBe('3.00');
    expect(original?.loss_amount).toBe('0.99');
    for (let i = 0; i < 3; i++) {
      const input = {
        sourceKind: 'POS' as const,
        saleId: 'thirds',
        lineId: '1',
        returnId: `third-return-${i}`,
        returnLineId: '1',
        qtyBase: new Decimal(1),
        returnedAt: new Date(),
      };
      await inTransaction(db, (tx) =>
        app.get(ExpiryCommerceService).recordReturnInTx(tx, staffContext(adminId, 'ADMIN'), input),
      );
      await inTransaction(db, (tx) =>
        app.get(ExpiryCommerceService).recordReturnInTx(tx, staffContext(adminId, 'ADMIN'), input),
      );
    }
    expect((await detail(f.itemId)).markdowns[0]?.qtySold).toBe('0');
    expect(
      (
        await sql.query<{ total: string }>(
          'SELECT sum(amount)::text AS total FROM payroll_source_deductions WHERE source_key LIKE $1',
          [`%third%`],
        )
      ).rows[0]?.total,
    ).toBe('0.00');
    expect(
      await codeOf(
        inTransaction(db, (tx) =>
          app.get(ExpiryCommerceService).recordReturnInTx(tx, staffContext(adminId, 'ADMIN'), {
            sourceKind: 'POS',
            saleId: 'thirds',
            lineId: '1',
            returnId: 'too-many',
            returnLineId: '1',
            qtyBase: new Decimal(1),
            returnedAt: new Date(),
          }),
        ),
      ),
    ).toBe('CONFLICT');
  });
  it('counts the system price even for goods the supplier gave free (ADR-0356)', async () => {
    const f = await fixture({ freeGoods: true, unitPrice: '1', chargeEmployees: false });
    expect(f.commerce.source?.promotionEvidence).toBe('FREE_GOODS');
    await record(sale(f, 'free-source'));
    expect(
      (
        await sql.query<{ loss_amount: string }>(
          'SELECT loss_amount::text FROM expiry_sale_allocations WHERE sale_id=$1',
          ['free-source'],
        )
      ).rows[0]?.loss_amount,
    ).toBe('149.00');
  });
  it('returns concurrently as app while immutable sale evidence keeps UPDATE revoked', async () => {
    const permissions = (
      await sql.query<{ can_update: boolean }>(
        "SELECT has_table_privilege(current_user,'expiry_sale_allocations','UPDATE') AS can_update",
      )
    ).rows[0];
    expect(permissions?.can_update).toBe(false);
    const f = await fixture({ qty: '2', costAmount: '200' });
    await record(sale(f, 'parallel-returns-sale', '2'));
    await Promise.all(
      ['a', 'b'].map((suffix) =>
        inTransaction(db, (tx) =>
          app.get(ExpiryCommerceService).recordReturnInTx(tx, staffContext(adminId, 'ADMIN'), {
            sourceKind: 'POS',
            saleId: 'parallel-returns-sale',
            lineId: '1',
            returnId: `parallel-returns-${suffix}`,
            returnLineId: '1',
            qtyBase: new Decimal(1),
            returnedAt: new Date(),
          }),
        ),
      ),
    );
    expect((await detail(f.itemId)).markdowns[0]?.qtySold).toBe('0');
    const sum = (
      await sql.query<{ amount: string }>(
        'SELECT sum(amount)::text AS amount FROM payroll_source_deductions WHERE source_key LIKE $1',
        ['%parallel-returns%'],
      )
    ).rows[0];
    expect(sum?.amount).toBe('0.00');
  });
  it('shows purchase-discount evidence separately from acquisition stock cost', async () => {
    const f = await fixture({ purchaseDiscount: '100' });
    expect(f.commerce.source?.promotionEvidence).toBe('DISCOUNT');
    expect(f.commerce.source?.first).toMatchObject({
      grossAmount: '1000',
      discountAmount: '100',
      freeGoods: false,
    });
    expect(f.commerce.source?.current).toMatchObject({
      accountingAmount: '1000',
      supplierNetAmount: '900',
      unitCost: '100.00000000',
    });
  });
  it('expands real role IDs and explicit active users with deduplication', async () => {
    const disabled = await seedUser(app, { status: 'DISABLED' });
    const role = (await sql.query<{ id: string }>("SELECT id::text FROM roles WHERE code='ADMIN'"))
      .rows[0];
    if (!role) throw new Error('admin role missing');
    const expanded = await inTransaction(db, (tx) =>
      app
        .get(UserNamesService)
        .activeLiableUsers([Number.parseInt(role.id, 10)], [adminId, disabled.id], false, tx),
    );
    expect(expanded.filter((user) => user.id === adminId)).toHaveLength(1);
    expect(expanded.some((user) => user.id === disabled.id)).toBe(false);
    expect(expanded.map((user) => user.id)).toEqual(
      expanded.map((user) => user.id).sort((a, b) => a - b),
    );
  });
  it('serializes opposing multibarcode port batches before financial rows', async () => {
    const a = await fixture(),
      b = await fixture();
    await Promise.all(
      [
        [a, b],
        [b, a],
      ].map((fixtures, batch) =>
        inTransaction(db, async (tx) => {
          for (const [index, f] of fixtures.entries())
            await app
              .get(ExpiryCommerceService)
              .recordSaleInTx(tx, staffContext(adminId, 'ADMIN'), {
                ...sale(f, `batch-${batch}`),
                lineId: String(index),
              });
        }),
      ),
    );
    expect((await detail(a.itemId)).markdowns[0]?.qtySold).toBe('2');
    expect((await detail(b.itemId)).markdowns[0]?.qtySold).toBe('2');
  });
  it('guards immutable finance history, source over-allocation, finite values and unsafe price overrides', async () => {
    const f = await fixture();
    expect(
      await sqlStateOf(
        sql.query('UPDATE expiry_markdowns SET unit_price=1 WHERE id=$1', [f.markdown.id]),
      ),
    ).toBe('42501');
    expect(
      await sqlStateOf(sql.query('DELETE FROM expiry_markdowns WHERE id=$1', [f.markdown.id])),
    ).toBe('42501');
    expect(
      await sqlStateOf(
        sql.query('UPDATE expiry_markdown_balances SET qty_sold=999 WHERE markdown_id=$1', [
          f.markdown.id,
        ]),
      ),
    ).toBe('23514');
    expect(await codeOf(record({ ...sale(f, 'nan'), qtyBase: new Decimal('NaN') }))).toBe(
      'VALIDATION_FAILED',
    );
    expect(
      await record({
        ...sale(f, 'manual-override'),
        grossAmount: new Decimal(1),
        revenueAmount: new Decimal(1),
      }),
    ).toMatchObject({ allocated: false, reason: 'EXPIRY_PRICE_MISMATCH' });
    const duplicate = (
      await http()
        .post('/api/v1/expiry/items')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          productId: f.product.id,
          expiryDate: businessDate(),
          qtyFloor: '1',
          qtyWarehouse: '0',
          allowDuplicate: true,
        })
        .expect(201)
    ).body as { id: number };
    expect((await detail(duplicate.id)).source).toBeNull();
    await http()
      .put(`/api/v1/expiry/items/${duplicate.id}/source`)
      .set(bearer(admin))
      .send({ expectedVersion: 0, receiptLineId: f.receiptLineId, qtyBase: '1' })
      .expect(422);
  });
  it('refuses standalone sale/return evidence without the matching bounded balance update', async () => {
    const f = await fixture({ qty: '1', costAmount: '100' });
    const shares = people.map((userId) => ({ userId, amount: '25.00' }));
    expect(
      await sqlStateOf(
        sql.query(
          `INSERT INTO expiry_sale_allocations(markdown_id,source_kind,sale_id,line_id,source_key,qty_base,cost_amount,revenue_amount,loss_amount,shares,sold_at,input)
      VALUES($1,'POS','standalone','1','standalone',1,100,50,50,$2::jsonb,now(),'{}')`,
          [f.markdown.id, JSON.stringify(shares)],
        ),
      ),
    ).toBe('23514');
    expect(
      (await sql.query('SELECT id FROM expiry_sale_allocations WHERE sale_id=$1', ['standalone']))
        .rows,
    ).toHaveLength(0);
    const allocation = await record(sale(f, 'real-before-standalone-return'));
    expect(allocation.allocated).toBe(true);
    expect(
      await sqlStateOf(
        sql.query(
          `INSERT INTO expiry_return_allocations(sale_allocation_id,source_key,qty_base,loss_amount,shares,returned_at)
      VALUES($1,'standalone-return',1,50,$2::jsonb,now())`,
          [
            allocation.allocationId,
            JSON.stringify(people.map((userId) => ({ userId, amount: '-25.00' }))),
          ],
        ),
      ),
    ).toBe('23514');
    expect((await detail(f.itemId)).markdowns[0]?.qtySold).toBe('1');
  });
  it('archival withdraws labels permanently while preserving genuine earlier offline sales', async () => {
    const f = await fixture();
    const historical = sale(f, 'before-archive');
    await http()
      .put(`/api/v1/expiry/items/${f.itemId}/status`)
      .set(bearer(admin))
      .send({ status: 'ARCHIVED' })
      .expect(200);
    expect(
      (await app.get(ExpiryCommerceService).snapshots(db, { warehouseId })).some(
        (row) => row.id === f.markdown.id,
      ),
    ).toBe(false);
    expect(await record(historical)).toMatchObject({ allocated: true });
    expect(await record(sale(f, 'after-archive'))).toMatchObject({
      allocated: false,
      reason: 'EXPIRY_APPROVAL_INVALID',
    });
    await http()
      .put(`/api/v1/expiry/items/${f.itemId}/status`)
      .set(bearer(admin))
      .send({ status: 'REVIEW' })
      .expect(200);
    expect(
      (await app.get(ExpiryCommerceService).snapshots(db, { warehouseId })).some(
        (row) => row.id === f.markdown.id,
      ),
    ).toBe(false);
  });
  it('rejects unsupported zero/below-cost no-liability publication and permits an above-cost price-only revision', async () => {
    const f = await fixture();
    await http()
      .post(`/api/v1/expiry/markdowns/${f.markdown.id}/stop`)
      .set(bearer(admin))
      .set(idempotency())
      .expect(201);
    await http()
      .put(`/api/v1/expiry/items/${f.itemId}/liability`)
      .set(bearer(admin))
      .send({ type: 'NONE', roleIds: [], userIds: [] })
      .expect(200);
    const basis = await detail(f.itemId);
    const body = {
      expectedVersion: 1,
      expectedSourceVersion: basis.sourceVersion,
      expectedCostingVersion: basis.source?.current?.version ?? 0,
      expectedLiabilityFingerprint: basis.liabilityFingerprint,
      receiptLineId: f.receiptLineId,
      qtyBase: '10',
      warehouseId,
      channel: 'RETAIL',
      contextId: 456,
      unitPrice: '50',
    };
    await http()
      .post(`/api/v1/expiry/items/${f.itemId}/markdowns`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ ...body, payrollMonth: businessDate().slice(0, 7) })
      .expect(422);
    await http()
      .post(`/api/v1/expiry/items/${f.itemId}/markdowns`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ ...body, unitPrice: '0' })
      .expect(422);
    const after = (
      await http()
        .post(`/api/v1/expiry/items/${f.itemId}/markdowns`)
        .set(bearer(admin))
        .set(idempotency())
        .send({ ...body, unitPrice: '150' })
        .expect(201)
    ).body as ExpiryCommerceView;
    expect(after.markdowns[0]).toMatchObject({
      unitPrice: '150',
      liableUserIds: [],
      payrollMonth: null,
    });
  });
  it('prices a percent discount off the till price, charges the people picked and refuses an unpriced product (ADR-0358 #4-#6)', async () => {
    const f = await fixture({ systemCost: true, chargeEmployees: false, liableUserIds: [] });
    await http()
      .post(`/api/v1/expiry/markdowns/${f.markdown.id}/stop`)
      .set(bearer(admin))
      .set(idempotency())
      .expect(201);
    const basis = await detail(f.itemId);
    const body = {
      expectedVersion: basis.itemVersion,
      expectedSourceVersion: basis.sourceVersion,
      expectedLiabilityFingerprint: basis.liabilityFingerprint,
      qtyBase: '4',
      warehouseId,
      channel: 'RETAIL',
      contextId: 456,
      chargeEmployees: true,
      payrollMonth: businessDate().slice(0, 7),
    };
    const post = (value: Record<string, unknown>) =>
      http()
        .post(`/api/v1/expiry/items/${f.itemId}/markdowns`)
        .set(bearer(admin))
        .set(idempotency())
        .send(value);
    // A percent sets the price itself; it takes no fixed price, buy/get or out-of-range value.
    await post({ ...body, discountPercent: 30, unitPrice: '10', liableUserIds: people }).expect(
      422,
    );
    await post({ ...body, discountPercent: 100, liableUserIds: people }).expect(422);
    // People are picked only when employees are charged, and must be active users.
    await post({
      ...body,
      discountPercent: 30,
      chargeEmployees: false,
      liableUserIds: people,
    }).expect(422);
    await post({ ...body, discountPercent: 30, liableUserIds: [999_999_999] }).expect(422);
    const picked = [people[0] ?? 0];
    const published = (
      await post({ ...body, discountPercent: 30, liableUserIds: picked }).expect(201)
    ).body as ExpiryCommerceView;
    // 150 at the till less 30 % is 105; the loss counts from the catalogue unit price 150.
    expect(published.markdowns[0]).toMatchObject({
      unitPrice: '105',
      priceMode: 'FIXED',
      discountPercent: 30,
      lossBasis: 'UNIT_PRICE',
      lossUnitPrice: '150',
      liableUserIds: picked,
    });
    // The picked person becomes the record's liability, so the next approval starts from them.
    expect(published.liableUsers.map((user) => user.id)).toEqual(picked);
    const offer = published.markdowns[0];
    if (!offer) throw new Error('percent approval missing');
    await record(sale({ ...f, markdown: offer }, 'percent-sale', '2'));
    const row = (
      await sql.query<{ loss: string; shares: number }>(
        'SELECT loss_amount::text AS loss, jsonb_array_length(shares) AS shares FROM expiry_sale_allocations WHERE sale_id=$1',
        ['percent-sale'],
      )
    ).rows[0];
    expect(row).toEqual({ loss: '90.00', shares: 1 });
    // A product with no catalogue price in force cannot be approved: there is no loss basis.
    const p = await product();
    const unit = p.units.find((row) => row.isBase);
    if (!unit) throw new Error('base unit missing');
    const item = (
      await http()
        .post('/api/v1/expiry/items')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          productId: p.id,
          expiryDate: f.markdown.expiryDate,
          qtyFloor: '2',
          qtyWarehouse: '0',
          allowDuplicate: true,
        })
        .expect(201)
    ).body as { id: number; editVersion: number };
    const bare = await detail(item.id);
    expect(
      (await http().get(`/api/v1/expiry/items/${item.id}/prices`).set(bearer(admin)).expect(200))
        .body,
    ).toMatchObject({ catalogUnitPrice: null });
    await http()
      .post(`/api/v1/expiry/items/${item.id}/markdowns`)
      .set(bearer(admin))
      .set(idempotency())
      .send({
        expectedVersion: item.editVersion,
        expectedSourceVersion: bare.sourceVersion,
        expectedLiabilityFingerprint: bare.liabilityFingerprint,
        qtyBase: '2',
        warehouseId,
        channel: 'RETAIL',
        contextId: 456,
        unitPrice: '50',
        chargeEmployees: false,
      })
      .expect(422);
  });
  it('requires the exact source and liability basis reviewed by the operator; cost no longer matters', async () => {
    const f = await fixture();
    await http()
      .post(`/api/v1/expiry/markdowns/${f.markdown.id}/stop`)
      .set(bearer(admin))
      .set(idempotency())
      .expect(201);
    const old = f.commerce;
    const body = {
      expectedVersion: old.itemVersion,
      expectedSourceVersion: old.sourceVersion,
      expectedCostingVersion: old.source?.current?.version,
      expectedLiabilityFingerprint: old.liabilityFingerprint,
      receiptLineId: f.receiptLineId,
      qtyBase: '10',
      warehouseId,
      channel: 'RETAIL',
      contextId: 456,
      unitPrice: '50',
      payrollMonth: businessDate().slice(0, 7),
    };
    const post = (value: Record<string, unknown>) =>
      http()
        .post(`/api/v1/expiry/items/${f.itemId}/markdowns`)
        .set(bearer(admin))
        .set(idempotency())
        .send(value);
    await post({ ...body, expectedSourceVersion: old.sourceVersion + 1 }).expect(409);
    await http()
      .put(`/api/v1/receipts/${f.receiptId}/costs`)
      .set(bearer(admin))
      .set(idempotency())
      .send({
        costingVersion: 1,
        noteTotalAmount: '1200',
        lines: [{ lineId: f.receiptLineId, amount: '1200' }],
      })
      .expect(200);
    await http()
      .put(`/api/v1/expiry/items/${f.itemId}/liability`)
      .set(bearer(admin))
      .send({ type: 'NONE', roleIds: [], userIds: [] })
      .expect(200);
    await post(body).expect(409);
    expect((await detail(f.itemId)).markdowns).toHaveLength(1);
    expect(
      (
        await sql.query('SELECT id FROM payroll_source_deductions WHERE source_reference=$1', [
          `expiry:${f.itemId}/markdown:${f.markdown.id}`,
        ])
      ).rows,
    ).toHaveLength(0);
  });
});
