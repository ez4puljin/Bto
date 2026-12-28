import type { NestExpressApplication } from '@nestjs/platform-express';
import { Decimal } from '@tugeel/shared/money';
import { addDays, businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import type { ProductJson } from '../harness/catalog';
import { financeApi, type InvoiceJson, salesFlow } from '../harness/finance';
import { bearer, customRoleUser, login, seedUser } from '../harness/identity';
import { partnersApi } from '../harness/partners';

interface FigureJson {
  sales: string;
  comparable: string | null;
  previous: string | null;
}
interface ProgressJson {
  from: string;
  to: string;
  since: string | null;
  comparison: { currentFrom: string; from: string; to: string; until: string | null } | null;
  filter: { supplier: { id: number; name: string } | null; rep: { id: number } | null };
  totals: FigureJson & { orders: number; customers: number };
  points: string[];
  warehouses: (FigureJson & {
    id: number;
    sold: string[];
    previousSold: (string | null)[];
    categories: (FigureJson & { id: number | null })[];
  })[];
  categories: (FigureJson & { id: number | null })[];
  suppliers: (FigureJson & { id: number | null; name: string | null })[];
  reps: (FigureJson & { userId: number | null; app: boolean; orders: number })[];
  customers: (FigureJson & { id: number; orders: number })[];
  products: (FigureJson & { id: number; qty: string })[];
}

const d = (value: string) => new Decimal(value);

/**
 * «Агуулахын борлуулалтын биелэлт» (ADR-0427): the invoices with VAT less the credit notes, against
 * the same days before, by warehouse, supplier, order author and customer. The database is shared,
 * so exact figures are asked of our own supplier. Fictitious data only.
 */
describe('warehouse sales progress', () => {
  let app: NestExpressApplication;
  let migrator: Client;
  let viewer: string;
  let office: string;
  let rep: { id: number };
  let supplier: { id: number };
  let shop: { id: number };
  let other: { id: number };
  let flow: Awaited<ReturnType<typeof salesFlow>>;
  let milk: ProductJson;
  let tea: ProductJson;
  let now: InvoiceJson;
  let earlier: InvoiceJson;
  let credit: Decimal;
  const today = businessDate();
  const get = (token: string, query: Record<string, unknown>) =>
    request(app.getHttpServer())
      .get('/api/v1/reports/warehouse-progress')
      .query(query)
      .set(bearer(token));
  const read = async (query: Record<string, unknown>) =>
    (await get(viewer, query).expect(200)).body as ProgressJson;

  beforeAll(async () => {
    app = await createHttpApp();
    migrator = await connectAs('migrator');
    const admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    office = (await login(app, await seedUser(app, { roles: ['OFFICE'] }))).accessToken;
    viewer = await customRoleUser(app, admin, ['reports.view']);
    rep = await seedUser(app, { roles: ['ADMIN'] });
    flow = await salesFlow(app, admin, 'WP');
    milk = await flow.product('9401', 'Сүү WP', '1000', '100');
    tea = await flow.product('9402', 'Цай WP', '2000', '100');
    const partners = partnersApi(app, admin);
    supplier = await partners.supplier({ name: 'Биелэлтийн нийлүүлэгч WP' });
    shop = await partners.customer({ name: 'Биелэлтийн дэлгүүр WP' });
    other = await partners.customer({ name: 'Нөгөө дэлгүүр WP' });
    // Milk is the supplier's; the tea has nobody.
    await migrator.query('DELETE FROM product_suppliers WHERE product_id = $1', [milk.id]);
    await migrator.query(
      'INSERT INTO product_suppliers (product_id, supplier_id, is_main) VALUES ($1, $2, true)',
      [milk.id, supplier.id],
    );
    const finance = financeApi(app, admin);
    const sell = async (customerId: number, lines: { productUnitId: number; qty: string }[]) => {
      const draft = await flow.draft(customerId, lines);
      await migrator.query('UPDATE sales_orders SET created_by = $2 WHERE id = $1', [
        draft.id,
        rep.id,
      ]);
      await flow.sell(draft.id);
      const invoice = await finance.invoiceOfOrder(draft.id);
      if (!invoice) throw new Error('no invoice');
      return invoice;
    };
    now = await sell(shop.id, [
      { productUnitId: flow.pcs(milk), qty: '10' },
      { productUnitId: flow.pcs(tea), qty: '1' },
    ]);
    earlier = await sell(other.id, [{ productUnitId: flow.pcs(milk), qty: '4' }]);
    // The first day of the week before.
    await migrator.query(
      `UPDATE invoices SET invoice_date = $2, created_at = created_at - interval '13 days'
        WHERE id = $1`,
      [earlier.id, addDays(today, -13)],
    );
    const milkLine = now.lines?.find((line) => line.productId === milk.id);
    const note = (
      await finance
        .creditNote({
          invoiceId: now.id,
          reason: 'Биелэлтийн буцаалт',
          warehouseId: flow.wh.id,
          lines: [{ invoiceLineId: milkLine?.id ?? 0, qty: '2' }],
        })
        .expect(201)
    ).body as { total: string };
    credit = d(note.total);
  });
  afterAll(async () => {
    await migrator.end();
    await app.close();
  });

  it('is read with reports.view only', async () => {
    await get(office, { period: 'WEEK' }).expect(403);
    await get(viewer, { period: 'YEAR' }).expect(422);
  });

  it('puts a week against the week before, returns taken off, VAT in', async () => {
    const view = await read({ period: 'WEEK', supplierId: supplier.id, products: true });
    const milkSold = d(now.lines?.find((line) => line.productId === milk.id)?.total ?? '0');
    const sales = milkSold.minus(credit).toFixed(2);
    const figure = { sales, comparable: sales, previous: earlier.total };
    expect(view).toMatchObject({
      from: addDays(today, -6),
      to: today,
      comparison: {
        currentFrom: addDays(today, -6),
        from: addDays(today, -13),
        to: addDays(today, -7),
      },
      filter: { supplier: { id: supplier.id, name: 'Биелэлтийн нийлүүлэгч WP' }, rep: null },
      totals: { ...figure, orders: 1, customers: 1 },
    });
    expect(view.comparison?.until).toMatch(/^\d\d:\d\d$/);
    expect(view.points).toHaveLength(7);
    expect(view.warehouses).toHaveLength(1);
    expect(view.warehouses[0]).toMatchObject({ id: flow.wh.id, ...figure });
    expect(view.warehouses[0]?.categories).toEqual([expect.objectContaining(figure)]);
    // Today is the last column; the earlier sale stands under the first.
    expect(view.warehouses[0]?.sold.at(-1)).toBe(sales);
    expect(view.warehouses[0]?.previousSold[0]).toBe(earlier.total);
    expect(view.suppliers).toEqual([expect.objectContaining({ id: supplier.id, ...figure })]);
    expect(view.reps).toEqual([
      expect.objectContaining({ userId: rep.id, app: false, orders: 1, ...figure }),
    ]);
    // Who bought only before is on the list too: a customer who stopped.
    expect(view.customers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: shop.id, sales, previous: '0.00', orders: 1 }),
        expect.objectContaining({ id: other.id, sales: '0.00', previous: earlier.total }),
      ]),
    );
    expect(view.products).toEqual([
      expect.objectContaining({ id: milk.id, qty: '8.000', ...figure }),
    ]);
  });

  it('narrows to a rep, a customer and a warehouse; the warehouses stay to choose from', async () => {
    const byRep = await read({ period: 'TODAY', repUserId: rep.id });
    const sales = d(now.total).minus(credit).toFixed(2);
    expect(byRep.totals).toMatchObject({ sales, previous: '0.00', orders: 1 });
    expect(byRep.suppliers.map((row) => row.id)).toEqual(
      expect.arrayContaining([supplier.id, null]),
    );
    expect(byRep.products).toEqual([]);
    expect(byRep.warehouses.flatMap((row) => row.sold).reduce((a, b) => a.plus(b), d('0'))).toEqual(
      d(sales),
    );
    const elsewhere = await read({ period: 'WEEK', customerId: shop.id, warehouseId: 999_999 });
    expect(elsewhere.totals.sales).toBe('0.00');
    expect(elsewhere.warehouses.map((row) => row.id)).toEqual([flow.wh.id]);
  });
});
