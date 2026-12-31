import { businessDate } from '@tugeel/shared/time';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import { connectAs, createHttpApp } from '../harness/apps';
import { bearer, login, seedUser } from '../harness/identity';
import { partnersApi } from '../harness/partners';

/** One partner is a customer or a supplier, never both (ADR-0306). */
describe('partner links', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let api: ReturnType<typeof partnersApi>;
  let accountant: string;
  let office: string;

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    const token = async (role: string) =>
      (await login(app, await seedUser(app, { roles: [role] }))).accessToken;
    api = partnersApi(app, await token('ADMIN'));
    accountant = await token('ACCOUNTANT');
    office = await token('OFFICE');
  });
  afterAll(async () => {
    await sql.end();
    await app.close();
  });

  it('refuses a customer under a supplier code and a supplier under a customer code', async () => {
    await api.supplier({ code: '7710001', name: 'Линк нийлүүлэгч 1' });
    const customer = await api
      .http()
      .post('/api/v1/customers')
      .set(api.auth)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ kind: 'COMPANY', code: '7710001', name: 'Давхар', settlementGroup: 'DAY_20' })
      .expect(409);
    expect(customer.body).toMatchObject({ code: 'PARTNER_CODE_TAKEN' });
    await api.customer({ code: '7710002', name: 'Линк харилцагч 2' });
    const supplier = await api
      .http()
      .post('/api/v1/suppliers')
      .set(api.auth)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ code: '7710002', name: 'Давхар нийлүүлэгч' })
      .expect(409);
    expect(supplier.body).toMatchObject({ code: 'PARTNER_CODE_TAKEN' });
  });

  it('turns «Бараа худалдан авагч» on and off through one linked customer card', async () => {
    const supplier = await api.supplier({ code: '7720001', name: 'Худалдан авагч нийлүүлэгч' });
    const on = await api
      .http()
      .put(`/api/v1/suppliers/${supplier.id}/buyer`)
      .set(bearer(accountant))
      .send({ on: true })
      .expect(200);
    const customerId = (on.body as { buyer: { customerId: number; active: boolean } }).buyer
      .customerId;
    expect(on.body).toMatchObject({ buyer: { active: true } });
    const card = await api.getCustomer(customerId);
    expect(card).toMatchObject({ code: '7720001', supplierId: supplier.id, status: 'ACTIVE' });

    const off = await api
      .http()
      .put(`/api/v1/suppliers/${supplier.id}/buyer`)
      .set(bearer(accountant))
      .send({ on: false })
      .expect(200);
    expect(off.body).toMatchObject({ buyer: { customerId, active: false } });
    expect(await api.getCustomer(customerId)).toMatchObject({ status: 'INACTIVE' });

    await api
      .http()
      .put(`/api/v1/suppliers/${supplier.id}/buyer`)
      .set(bearer(office))
      .send({ on: true })
      .expect(403);
  });

  it('links the twin card Erkhet made instead of making a second one', async () => {
    // A pair as the migration left it: the same code on both lists, written past the guard.
    const supplier = await api.supplier({ code: '7730001', name: 'Ихэр нийлүүлэгч' });
    const { rows } = await sql.query<{ id: string }>(
      `INSERT INTO customers (code, kind, name, search_text, search_phonetic, search_version,
         settlement_group, status)
       VALUES ('7730001', 'COMPANY', 'Ихэр нийлүүлэгч', 'x', 'x', 1, 'DAY_20', 'INACTIVE')
       RETURNING id`,
    );
    const twin = Number(rows[0]?.id);
    const on = await api
      .http()
      .put(`/api/v1/suppliers/${supplier.id}/buyer`)
      .set(bearer(accountant))
      .send({ on: true })
      .expect(200);
    expect(on.body).toMatchObject({ buyer: { customerId: twin, active: true } });
  });

  it('keeps one name on a supplier and its buyer card (ADR-0431)', async () => {
    const supplier = await api.supplier({ code: '7735001', name: 'Хуучин нэр ХХК' });
    const on = await api
      .http()
      .put(`/api/v1/suppliers/${supplier.id}/buyer`)
      .set(bearer(accountant))
      .send({ on: true })
      .expect(200);
    const cardId = (on.body as { buyer: { customerId: number } }).buyer.customerId;
    const rename = (path: string, headers: Record<string, string>, body: object) =>
      api.http().patch(`/api/v1/${path}`).set(headers).send(body);
    const names = async () =>
      (
        await sql.query<{ supplier: string; card: string }>(
          `SELECT s.name AS supplier, c.name AS card
           FROM suppliers s JOIN customers c ON c.supplier_id = s.id WHERE s.id = $1`,
          [supplier.id],
        )
      ).rows[0];

    await rename(`suppliers/${supplier.id}`, api.auth, { name: 'Шинэ нэр ХХК' }).expect(200);
    expect(await names()).toEqual({ supplier: 'Шинэ нэр ХХК', card: 'Шинэ нэр ХХК' });

    // From the card's side too, with the card's other fields in the same save.
    const both = await rename(`customers/${cardId}`, api.auth, {
      name: 'Дахин нэр ХХК',
      note: 'Тэмдэглэл',
    }).expect(200);
    expect(both.body).toMatchObject({ name: 'Дахин нэр ХХК', note: 'Тэмдэглэл' });
    expect(await names()).toEqual({ supplier: 'Дахин нэр ХХК', card: 'Дахин нэр ХХК' });

    // Without the suppliers' right the name stays, the card's own fields change.
    const refused = await rename(`customers/${cardId}`, bearer(accountant), { name: 'Өөр' });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: 'FORBIDDEN' });
    await rename(`customers/${cardId}`, bearer(accountant), {
      name: 'Дахин нэр ХХК',
      note: 'Нягтлан',
    }).expect(200);
    expect(await names()).toEqual({ supplier: 'Дахин нэр ХХК', card: 'Дахин нэр ХХК' });

    // Another supplier's name is refused on either side and changes neither.
    await api.supplier({ code: '7735002', name: 'Эзэнтэй нэр' });
    const taken = await rename(`customers/${cardId}`, api.auth, { name: 'Эзэнтэй нэр' });
    expect(taken.status).toBe(409);
    expect(taken.body).toMatchObject({
      code: 'DUPLICATE_VALUE',
      params: { constraint: 'suppliers_name_key_key' },
    });
    expect(await names()).toEqual({ supplier: 'Дахин нэр ХХК', card: 'Дахин нэр ХХК' });
  });

  it('makes a customer a supplier that keeps the customer card as its buying side', async () => {
    const customer = await api.customer({ code: '7740001', name: 'Нийлүүлэгч болох' });
    const made = await api
      .http()
      .post(`/api/v1/customers/${customer.id}/to-supplier`)
      .set(bearer(accountant))
      .expect(200);
    const supplierId = (made.body as { id: number }).id;
    expect(await api.getCustomer(customer.id)).toMatchObject({ supplierId, status: 'ACTIVE' });
    const supplier = await api.http().get(`/api/v1/suppliers/${supplierId}`).set(api.auth);
    expect(supplier.body).toMatchObject({
      code: '7740001',
      buyer: { customerId: customer.id, active: true },
    });
  });

  it('keeps the payable on the supplier and the receivable on its buyer card', async () => {
    const supplier = await api.supplier({ code: '7750001', name: 'Нэг түнш' });
    const on = await api
      .http()
      .put(`/api/v1/suppliers/${supplier.id}/buyer`)
      .set(bearer(accountant))
      .send({ on: true })
      .expect(200);
    const customerId = (on.body as { buyer: { customerId: number } }).buyer.customerId;
    const accounts = (await api.http().get('/api/v1/gl-accounts').set(api.auth).expect(200))
      .body as { id: number; role: string | null }[];
    const payable = accounts.find((row) => row.role === 'AP');
    const receivable = accounts.find((row) => row.role === 'AR');
    if (!payable || !receivable) throw new Error('the seeded AP and AR accounts are missing');
    // Each line names the other card, as a bank line matched to the wrong card would.
    const posted = await api
      .http()
      .post('/api/v1/journal-entries')
      .set(api.auth)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({
        entryDate: businessDate(),
        description: 'Бартер',
        lines: [
          { accountId: payable.id, debit: '1000.00', customerId },
          { accountId: receivable.id, credit: '1000.00', supplierId: supplier.id },
        ],
      })
      .expect(201);
    const lines = (
      posted.body as {
        lines: { accountId: number; customerId: number | null; supplierId: number | null }[];
      }
    ).lines;
    expect(lines.find((line) => line.accountId === payable.id)).toMatchObject({
      supplierId: supplier.id,
      customerId: null,
    });
    expect(lines.find((line) => line.accountId === receivable.id)).toMatchObject({
      customerId,
      supplierId: null,
    });
  });

  it('moves an amount between the two cards when one entry names both', async () => {
    const supplier = await api.supplier({ code: '7760001', name: 'Залруулах түнш' });
    const on = await api
      .http()
      .put(`/api/v1/suppliers/${supplier.id}/buyer`)
      .set(bearer(accountant))
      .send({ on: true })
      .expect(200);
    const customerId = (on.body as { buyer: { customerId: number } }).buyer.customerId;
    const accounts = (await api.http().get('/api/v1/gl-accounts').set(api.auth).expect(200))
      .body as { id: number; role: string | null }[];
    const payable = accounts.find((row) => row.role === 'AP');
    if (!payable) throw new Error('the seeded AP account is missing');
    const posted = await api
      .http()
      .post('/api/v1/journal-entries')
      .set(api.auth)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({
        entryDate: businessDate(),
        description: 'Карт хооронд шилжүүлэг',
        lines: [
          { accountId: payable.id, debit: '500.00', supplierId: supplier.id },
          { accountId: payable.id, credit: '500.00', customerId },
        ],
      })
      .expect(201);
    const lines = (
      posted.body as { lines: { customerId: number | null; supplierId: number | null }[] }
    ).lines;
    expect(lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ supplierId: supplier.id, customerId: null }),
        expect.objectContaining({ customerId, supplierId: null }),
      ]),
    );
  });
});
