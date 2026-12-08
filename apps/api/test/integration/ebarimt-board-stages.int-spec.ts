import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { EBARIMT_HOSTS } from '../../src/integrations/ebarimt';
import { createHttpApp } from '../harness/apps';
import { idempotency, type ProductJson } from '../harness/catalog';
import { FAKE_BUYER, FakePosapi } from '../harness/fake-posapi';
import { financeApi, type ProblemJson, salesFlow } from '../harness/finance';
import { bearer, login, seedUser } from '../harness/identity';
import { type CustomerJson, partnersApi } from '../harness/partners';

interface ReceiptJson {
  receiptType: string;
  customerTin: string | null;
  buyerName: string;
  status: string;
}

interface OrderJson {
  id: number;
  status: string;
  stageId: number | null;
}

/**
 * The boards' VAT stages (ADR-0302, owner 2026-12-08): a stage issuing an organisation's receipt
 * asks for the register number at the move and looks it up; a stage issuing a citizen's receipt
 * makes a B2C receipt whoever the customer is; and an order sold on one VAT stage never enters the
 * other, for anyone — one VAT receipt per order. The tax office's lookup is a fake; no PosAPI is
 * called (the receipts only wait for the store edge).
 */
describe('VAT stages on the boards', () => {
  let app: NestExpressApplication;
  let lookup: FakePosapi;
  let admin: string;
  let accountant: string;
  let flow: Awaited<ReturnType<typeof salesFlow>>;
  let water: ProductJson;
  let person: CustomerJson;
  let company: CustomerJson;

  const http = () => request(app.getHttpServer());
  const moveTo = (orderId: number, stageName: string, ebarimtBuyerNo?: string) =>
    http()
      .post(`/api/v1/sales-orders/${orderId}/move`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ stageId: flow.stage(stageName).id, ...(ebarimtBuyerNo ? { ebarimtBuyerNo } : {}) });
  const packed = async (customerId: number): Promise<number> => {
    const draft = await flow.draft(customerId, [{ productUnitId: flow.pcs(water), qty: '2' }]);
    await flow.pack(draft.id);
    return draft.id;
  };
  const receiptOf = async (orderId: number): Promise<ReceiptJson> => {
    const invoice = await financeApi(app, accountant).invoiceOfOrder(orderId);
    const receipt = (invoice as unknown as { ebarimt: ReceiptJson | null } | null)?.ebarimt;
    if (!receipt) throw new Error('the sale prepared no receipt');
    return receipt;
  };

  beforeAll(async () => {
    lookup = new FakePosapi();
    await lookup.start();
    const hosts = { api: lookup.url, auth: `${lookup.url}/auth/realms/Test` };
    app = await createHttpApp({
      override: (builder) =>
        builder.overrideProvider(EBARIMT_HOSTS).useValue({ STAGING: hosts, PRODUCTION: hosts }),
    });
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    accountant = (await login(app, await seedUser(app, { roles: ['ACCOUNTANT'] }))).accessToken;
    flow = await salesFlow(app, admin, 'VS', { vatStages: true });
    water = await flow.product('8701', 'НӨАТ шатны ус', '1000', '500');
    const partners = partnersApi(app, admin);
    person = await partners.customer({ kind: 'INDIVIDUAL', name: 'Шатны иргэн' });
    company = await partners.customer({ name: 'Шатны компани', tin: '10000000009' });
  });
  afterAll(async () => {
    await app.close();
    await lookup.stop();
  });

  it('keeps the stages’ buyer as saved', () => {
    const stages = flow.pipeline.stages as unknown as { name: string; ebarimtBuyer: string }[];
    expect(stages.find((s) => s.name === 'Байгууллагын НӨАТ')?.ebarimtBuyer).toBe('ORGANIZATION');
    expect(stages.find((s) => s.name === 'Иргэний НӨАТ')?.ebarimtBuyer).toBe('CITIZEN');
    expect(stages.find((s) => s.name === 'Борлуулалт')?.ebarimtBuyer).toBe('CUSTOMER');
  });

  it('finds the organisation by its register number', async () => {
    const found = await http()
      .get('/api/v1/sales-orders/ebarimt-buyer')
      .query({ no: FAKE_BUYER.regNo })
      .set(bearer(admin))
      .expect(200);
    expect(found.body).toEqual({ tin: FAKE_BUYER.tin, name: FAKE_BUYER.name, vatPayer: true });
    const unknown = await http()
      .get('/api/v1/sales-orders/ebarimt-buyer')
      .query({ no: '7654321' })
      .set(bearer(admin))
      .expect(404);
    expect((unknown.body as ProblemJson).code).toBe('EBARIMT_TAXPAYER_NOT_FOUND');
  });

  it('sells on the organisation stage only with the register number, on that organisation', async () => {
    const id = await packed(person.id);
    const missing = await moveTo(id, 'Байгууллагын НӨАТ').expect(422);
    expect((missing.body as ProblemJson).code).toBe('EBARIMT_BUYER_REQUIRED');
    const unknown = await moveTo(id, 'Байгууллагын НӨАТ', '7654321').expect(404);
    expect((unknown.body as ProblemJson).code).toBe('EBARIMT_TAXPAYER_NOT_FOUND');
    expect((await flow.orders.get(id)).status).toBe('PACKED');

    const sold = await moveTo(id, 'Байгууллагын НӨАТ', FAKE_BUYER.regNo).expect(200);
    expect((sold.body as { order: OrderJson }).order.status).toBe('INVOICED');
    expect(await receiptOf(id)).toMatchObject({
      receiptType: 'B2B',
      customerTin: FAKE_BUYER.tin,
      buyerName: FAKE_BUYER.name,
      status: 'PENDING',
    });
  });

  it('makes a citizen’s receipt on the citizen stage, even for a company', async () => {
    const id = await packed(company.id);
    await moveTo(id, 'Иргэний НӨАТ').expect(200);
    expect(await receiptOf(id)).toMatchObject({ receiptType: 'B2C', customerTin: null });
  });

  it('never moves an order sold on one VAT stage onto the other one', async () => {
    const org = await packed(person.id);
    await moveTo(org, 'Байгууллагын НӨАТ', FAKE_BUYER.regNo).expect(200);
    const locked = await moveTo(org, 'Иргэний НӨАТ').expect(409);
    expect((locked.body as ProblemJson).code).toBe('EBARIMT_STAGE_LOCKED');
    expect((locked.body as ProblemJson).params).toMatchObject({
      from: 'Байгууллагын НӨАТ',
      to: 'Иргэний НӨАТ',
    });
    // Through another stage first: still refused, and back onto its own stage it only moves.
    await moveTo(org, 'Борлуулалт').expect(200);
    await moveTo(org, 'Иргэний НӨАТ').expect(409);
    await moveTo(org, 'Байгууллагын НӨАТ').expect(200);

    const citizen = await packed(person.id);
    await moveTo(citizen, 'Иргэний НӨАТ').expect(200);
    const back = await moveTo(citizen, 'Байгууллагын НӨАТ', FAKE_BUYER.regNo).expect(409);
    expect((back.body as ProblemJson).code).toBe('EBARIMT_STAGE_LOCKED');

    const number = (await flow.orders.get(org)).number ?? '';
    const receipts = (
      await http()
        .get('/api/v1/ebarimt/receipts')
        .query({ q: number })
        .set(bearer(accountant))
        .expect(200)
    ).body as { data: unknown[] };
    expect(receipts.data).toHaveLength(1);
  });
});
