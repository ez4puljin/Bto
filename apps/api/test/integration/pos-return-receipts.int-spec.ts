import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { addDays, businessDate } from '@tugeel/shared/time';
import { eq } from 'drizzle-orm';
import type { Client } from 'pg';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { posOfficeReturns, posSales } from '../../src/db/schema';
import { WholesaleRelayService } from '../../src/edge/ebarimt/wholesale-relay.service';
import { SyncRunner } from '../../src/edge/services/sync.runner';
import { ArLedgerService } from '../../src/modules/finance';
import { connectAs, createHttpApp } from '../harness/apps';
import { idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { createEdgeApp, edgeDatabase } from '../harness/edge';
import { approveExpiry } from '../harness/expiry-commerce';
import { FAKE_BUYER, FakePosapi } from '../harness/fake-posapi';
import { financeApi } from '../harness/finance';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi } from '../harness/inventory';
import { partnersApi } from '../harness/partners';
import {
  posActors,
  posApi,
  posStore,
  type SaleDocOptions,
  saleDoc,
  saleEvent,
} from '../harness/pos';

interface ReceiptJson {
  view: string;
  ddtd: string | null;
  total: string | null;
  message: string | null;
  printable: boolean;
}
interface ReturnJson {
  id: number;
  number: string;
  returnedTotal: string;
  difference: string;
  creditTotal: string;
  pointsTotal: string;
  paymentNumber: string | null;
  creditNoteNumber: string | null;
  receiptState: string;
  receipt: ReceiptJson | null;
}
interface SaleJson {
  saleId: number;
  kinds: string[];
  moneyOnly: boolean;
  creditOnly: boolean;
  lines: { saleLineId: number; returnableQty: string }[];
}

/**
 * ADR-0417: an office return corrects its sale's VAT receipt by itself, through the store edge and
 * a fake PosAPI, and takes back a sale partly on credit, paid by a partner voucher, with a bonus
 * card or from an expiry offer. Synthetic data only; never a real PosAPI.
 */
describe('office returns: the VAT receipt and the sales with more than money (ADR-0417)', () => {
  let central: NestExpressApplication;
  let edge: NestExpressApplication;
  let posapi: FakePosapi;
  let actors: Awaited<ReturnType<typeof posActors>>;
  let store: Awaited<ReturnType<typeof posStore>>;
  let organiser: ReturnType<typeof posApi>;
  let relay: WholesaleRelayService;
  let db: Db;
  let sql: Client;
  let cola: ProductJson; // 1300
  let bread: ProductJson; // 2600
  let candy: ProductJson; // 20120
  let shiftClientId: string;
  let cashBoxId: number;
  let issued = 0;

  /** A till's own receipt number: told apart from the fake PosAPI's by its first digits. */
  const tillDdtd = () => `9${String(++issued).padStart(32, '0')}`;
  const confirmed = () => ({
    status: 'CONFIRMED',
    ddtd: tillDdtd(),
    posapiDate: '2026-10-26 09:30:00',
    billIdSuffix: null,
    inactiveId: null,
  });
  const http = () => request(central.getHttpServer());
  const sell = async (
    lines: { product: ProductJson; qty: string; unitPrice?: string }[],
    extra: Record<string, unknown> = {},
    options: Partial<SaleDocOptions> = {},
    expiryBarcode?: string,
  ) => {
    const number = store.nextNumber();
    const doc = saleDoc(
      lines,
      {
        tillCode: store.till.code,
        shiftClientId,
        cashierUserId: store.cashierId,
        number,
        ...options,
      },
      store.retailPrice,
    );
    const first = (doc.lines as Record<string, unknown>[])[0];
    if (expiryBarcode && first) first.expiryBarcode = expiryBarcode;
    const [outcome] = await store.replay([saleEvent({ ...doc, ...extra })]);
    if (outcome?.status !== 'APPLIED') throw new Error(`sale: ${JSON.stringify(outcome)}`);
    const sale = (
      await http()
        .get('/api/v1/pos/office-returns/sale')
        .query({ number })
        .set(organiser.auth)
        .expect(200)
    ).body as SaleJson;
    return { ...sale, number, clientId: String(doc.clientId) };
  };
  const send = (sale: SaleJson, picks: [number, string][], extra: Record<string, unknown> = {}) =>
    http()
      .post('/api/v1/pos/office-returns')
      .set(organiser.auth)
      .set('Idempotency-Key', randomUUID())
      .send({
        saleId: sale.saleId,
        mode: 'CASH',
        lines: picks.map(([at, qty]) => ({ saleLineId: sale.lines[at]?.saleLineId, qty })),
        ...extra,
      });
  const giveBack = async (sale: SaleJson, ...picks: [number, string][]) => {
    const res = await send(sale, picks);
    if (res.status !== 201) throw new Error(`return ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body as ReturnJson;
  };
  const again = async (id: number) =>
    (await http().get(`/api/v1/pos/office-returns/${id}`).set(organiser.auth).expect(200))
      .body as ReturnJson;
  const drain = async () => {
    for (let turn = 0; turn < 10; turn += 1) {
      if ((await relay.runOnce()) === 'idle') return;
    }
    throw new Error('the relay never went idle');
  };
  const tillStatus = async (saleId: number) =>
    (
      await db.select({ s: posSales.ebarimtStatus }).from(posSales).where(eq(posSales.id, saleId))
    )[0]?.s;
  const itemsOf = (body: Record<string, unknown> | undefined) =>
    ((body?.receipts as { items: Record<string, unknown>[] }[] | undefined)?.[0]?.items ?? []).map(
      (item) => [item.name, item.qty, item.totalAmount],
    );
  const cash = async () =>
    String(
      (await financeApi(central, actors.admin).moneyAccounts()).find((one) => one.id === cashBoxId)
        ?.balance,
    );
  /** Net credit of the points owed to the members and net debit of what they cost. */
  const pointAccounts = async () => {
    const finance = financeApi(central, actors.admin);
    const net = async (code: string) => {
      const account = await finance.account(code);
      return Number.parseFloat(String(account.credit)) - Number.parseFloat(String(account.debit));
    };
    return { owed: await net('320301'), cost: -(await net('730301')) };
  };

  beforeAll(async () => {
    posapi = new FakePosapi();
    await posapi.start();
    central = await createHttpApp();
    await central.listen(0, '127.0.0.1');
    const port = (central.getHttpServer().address() as AddressInfo).port;
    db = central.get<Db>(DB);
    sql = await connectAs('app');
    actors = await posActors(central);
    store = await posStore(central, actors.admin, 'RR');
    await store.pos
      .setSettings({ ebarimtDistrictCode: '1234', ebarimtClassificationCode: '1234567' })
      .expect(200);
    cola = await store.product('9811', 'Кола', '1000', '200');
    bread = await store.product('9812', 'Талх', '2000', '100');
    candy = await store.product('9816', 'Чихэр', '15477', '50');
    shiftClientId = (await store.openShift('50000')).clientId;
    organiser = posApi(
      central,
      (await login(central, await seedUser(central, { roles: ['FLOOR_ORGANIZER'] }))).accessToken,
    );
    cashBoxId = (await financeApi(central, actors.admin).cashBox('RR-CASH')).id;
    await http()
      .put('/api/v1/pos/office-returns/settings')
      .set(bearer(actors.admin))
      .send({ moneyAccountId: cashBoxId, windowDays: 7 })
      .expect(200);
    edge = await createEdgeApp({
      databaseUrl: await edgeDatabase(),
      centralUrl: `http://127.0.0.1:${port}`,
      nodeToken: store.edgeToken,
      ebarimt: { posapiUrl: posapi.url, lookupUrl: posapi.url, timeoutMs: 1_500 },
      wholesaleRelay: true,
    });
    relay = edge.get(WholesaleRelayService);
    expect(await edge.get(SyncRunner).pullOnce()).toBe('changed');
  });
  afterAll(async () => {
    await edge?.close();
    await posapi?.stop();
    await sql?.end();
    if (central) {
      await expectReconciled(central);
      expect((await central.get(ArLedgerService).reconcile('MANUAL')).status).toBe('OK');
      await central.close();
    }
  });

  describe('the VAT receipt', () => {
    it('replaces the receipt by one of what the customer keeps, again and again, then cancels it', async () => {
      const facts = confirmed();
      const sale = await sell(
        [
          { product: cola, qty: '3' },
          { product: bread, qty: '1' },
        ],
        { ebarimt: facts },
      );
      const first = await giveBack(sale, [0, '1']);
      expect(first).toMatchObject({
        receiptState: 'REQUESTED',
        receipt: { view: 'WAITING', ddtd: null, printable: false },
      });
      // Nothing changed at the tax office yet: the till's receipt still stands.
      expect(await tillStatus(sale.saleId)).toBe('CONFIRMED');

      await drain();
      const sent = posapi.receiptPosts().at(-1);
      expect(sent).toMatchObject({
        type: 'B2C_RECEIPT',
        inactiveId: facts.ddtd,
        totalAmount: 5200,
        totalVAT: 472.73,
        payments: [{ code: 'CASH', status: 'PAID', paidAmount: 5200 }],
      });
      expect(itemsOf(sent)).toEqual([
        ['Кола', 2, 2600],
        ['Талх', 1, 2600],
      ]);
      const corrected = await again(first.id);
      expect(corrected.receipt).toMatchObject({
        view: 'ISSUED',
        total: '5200.00',
        printable: true,
      });
      expect(await tillStatus(sale.saleId)).toBe('CANCELLED');

      // The new receipt is printed for the customer with its own lottery, by the organiser.
      const printed = await http()
        .post(`/api/v1/pos/office-returns/${first.id}/receipt/print`)
        .set(organiser.auth)
        .expect(200);
      expect(printed.headers['cache-control']).toContain('no-store');
      expect(printed.body).toMatchObject({
        receipt: { ddtd: corrected.receipt?.ddtd, total: '5200.00', inactiveId: facts.ddtd },
        secrets: { lottery: expect.stringMatching(/^TEST-LOT-/) },
        copy: false,
      });
      await http()
        .post(`/api/v1/pos/office-returns/${first.id}/receipt/print`)
        .set(bearer(actors.warehouse))
        .expect(403);

      // A second return replaces the correction, not the till's receipt.
      const second = await giveBack(sale, [1, '1']);
      await drain();
      expect(posapi.receiptPosts().at(-1)).toMatchObject({
        inactiveId: corrected.receipt?.ddtd,
        totalAmount: 2600,
      });
      expect((await again(first.id)).receipt).toMatchObject({ view: 'REPLACED', printable: false });
      const standing = await again(second.id);
      expect(standing.receipt).toMatchObject({ view: 'ISSUED' });

      // The rest: nothing is kept, so the receipt in force is taken back.
      const posts = posapi.receiptPosts().length;
      const last = await giveBack(sale, [0, '2']);
      await drain();
      expect(posapi.receiptPosts()).toHaveLength(posts);
      expect(posapi.deletes().at(-1)).toMatchObject({ id: standing.receipt?.ddtd });
      expect((await again(last.id)).receipt).toMatchObject({ view: 'CANCELLED', printable: false });
      expect((await again(last.id)).receiptState).toBe('DONE');
    });

    it('says the VAT of what is kept to the cent, and a refused one goes again right (2026-12-29)', async () => {
      const sale = await sell([{ product: candy, qty: '7', unitPrice: '20120.00' }], {
        ebarimt: confirmed(),
      });
      const back = await giveBack(sale, [0, '3']);
      // What live asked for that day: the sold VAT less the returned part's, a cent too much.
      const asked = await sql.query(
        `update ebarimt_receipts set lines = jsonb_set(lines, '{0,vat}', '"7316.37"')
          where source_doc_type = 'POS_OFFICE_RETURN' and doc_number = $1`,
        [back.number],
      );
      expect(asked.rowCount).toBe(1);
      await drain();
      expect((await again(back.id)).receipt).toMatchObject({
        view: 'ERROR',
        message: expect.stringContaining('7316.36'),
      });

      await http()
        .post(`/api/v1/pos/office-returns/${back.id}/receipt/retry`)
        .set(organiser.auth)
        .set('Idempotency-Key', randomUUID())
        .expect(200);
      await drain();
      const sent = posapi.receiptPosts().at(-1) as { receipts: { items: object[] }[] };
      expect(sent).toMatchObject({ totalAmount: 80480, totalVAT: 7316.36 });
      expect(sent.receipts[0]?.items[0]).toMatchObject({ qty: 4, totalVAT: 7316.36 });
      expect((await again(back.id)).receipt?.view).toBe('ISSUED');
    });

    it('cancels the till’s own receipt when everything comes back at once', async () => {
      const facts = confirmed();
      const sale = await sell([{ product: cola, qty: '2' }], { ebarimt: facts });
      const all = await giveBack(sale, [0, '2']);
      expect(all.receipt?.view).toBe('WAITING');
      await drain();
      expect(posapi.deletes().at(-1)).toMatchObject({ id: facts.ddtd, date: facts.posapiDate });
      expect((await again(all.id)).receipt?.view).toBe('CANCELLED');
      expect(await tillStatus(sale.saleId)).toBe('CANCELLED');
    });

    it('waits for the till’s receipt that is still on its way, and corrects two returns at once', async () => {
      const sale = await sell([{ product: cola, qty: '4' }], {
        ebarimt: { ...confirmed(), status: 'PENDING', ddtd: null, posapiDate: null },
      });
      const one = await giveBack(sale, [0, '1']);
      const two = await giveBack(sale, [0, '1']);
      expect([one.receiptState, two.receiptState]).toEqual(['QUEUED', 'QUEUED']);
      const before = posapi.receiptPosts().length;
      await drain();
      expect(posapi.receiptPosts()).toHaveLength(before);
      expect((await again(two.id)).receipt?.view).toBe('WAITING');

      const facts = confirmed();
      const [outcome] = await store.replay([
        {
          kind: 'RECEIPT_STATUS',
          clientId: randomUUID(),
          receiptStatus: { saleClientId: sale.clientId, ebarimt: facts },
        },
      ]);
      expect(outcome?.status).toBe('APPLIED');
      await drain();
      expect(posapi.receiptPosts()).toHaveLength(before + 1);
      expect(posapi.receiptPosts().at(-1)).toMatchObject({
        inactiveId: facts.ddtd,
        totalAmount: 2600,
      });
      expect((await again(one.id)).receipt?.view).toBe('ISSUED');
      expect((await again(two.id)).receipt?.view).toBe('ISSUED');
    });

    it('changes no receipt where there is none, or for an exchange', async () => {
      const plain = await sell([{ product: cola, qty: '2' }]);
      expect(await giveBack(plain, [0, '1'])).toMatchObject({
        receiptState: 'NONE',
        receipt: null,
      });
      const sale = await sell([{ product: cola, qty: '2' }], { ebarimt: confirmed() });
      const swapped = await send(sale, [[0, '1']], {
        mode: 'EXCHANGE',
        given: [{ productUnitId: unitOf(cola, 'PCS').id, qty: '1' }],
      }).expect(201);
      expect(swapped.body).toMatchObject({ receiptState: 'NONE', receipt: null });
      expect(await relay.runOnce()).toBe('idle');
      expect(await tillStatus(sale.saleId)).toBe('CONFIRMED');
    });

    it('keeps a company’s receipt a company’s, and never hands it to an edge that would double it', async () => {
      const facts = confirmed();
      const sale = await sell(
        [{ product: bread, qty: '2' }],
        { ebarimt: facts },
        { receiptType: 'B2B', customerTin: FAKE_BUYER.tin },
      );
      const back = await giveBack(sale, [0, '1']);
      // A till server from before ADR-0417 asks without `replaces`: it does not know `inactiveId`.
      const old = await http()
        .post('/api/v1/pos/sync/ebarimt/claim')
        .set('Authorization', `Bearer ${store.edgeToken}`)
        .send({})
        .expect(200);
      expect(old.body).toEqual({ operation: null });
      await drain();
      expect(posapi.receiptPosts().at(-1)).toMatchObject({
        type: 'B2B_RECEIPT',
        customerTin: FAKE_BUYER.tin,
        inactiveId: facts.ddtd,
        totalAmount: 2600,
      });
      expect((await again(back.id)).receipt?.view).toBe('ISSUED');
    });

    it('shows a refusal and sends it again when asked', async () => {
      const facts = confirmed();
      const sale = await sell([{ product: cola, qty: '2' }], { ebarimt: facts });
      const back = await giveBack(sale, [0, '1']);
      const retry = () =>
        http().post(`/api/v1/pos/office-returns/${back.id}/receipt/retry`).set(organiser.auth);
      expect((await retry().expect(409)).body).toMatchObject({
        code: 'EBARIMT_RECEIPT_STATE_INVALID',
      });
      posapi.mode = 'error';
      await drain();
      expect((await again(back.id)).receipt).toMatchObject({
        view: 'ERROR',
        message: 'TEST: the receipt was refused',
      });
      // The till's receipt still stands: nothing replaced it.
      expect(await tillStatus(sale.saleId)).toBe('CONFIRMED');
      posapi.mode = 'ok';
      expect((await retry().expect(200)).body).toMatchObject({ receipt: { view: 'WAITING' } });
      await drain();
      expect((await again(back.id)).receipt?.view).toBe('ISSUED');
      expect(posapi.receiptPosts().at(-1)).toMatchObject({ inactiveId: facts.ddtd });
    });

    it('leaves a sale corrected by hand before this alone', async () => {
      const sale = await sell([{ product: cola, qty: '3' }], { ebarimt: confirmed() });
      const old = await giveBack(sale, [0, '1']);
      await drain();
      await db
        .update(posOfficeReturns)
        .set({ receiptState: 'PENDING', receiptId: null })
        .where(eq(posOfficeReturns.id, old.id));
      const next = await giveBack(sale, [0, '1']);
      expect(next.receipt).toMatchObject({ view: 'MANUAL', printable: false });
      expect((await again(old.id)).receipt?.view).toBe('MANUAL');
      expect(await relay.runOnce()).toBe('idle');
    });
  });

  describe('sales with more than money', () => {
    it('takes a sale partly on credit off the debt first, then pays money', async () => {
      const finance = financeApi(central, actors.admin);
      const customer = await partnersApi(central, actors.admin).customer({ name: 'Зээл RR' });
      const sale = await sell([{ product: cola, qty: '2' }], {
        customerId: customer.id,
        tenders: [
          { kind: 'CASH', amount: '1000.00', tendered: null },
          { kind: 'CREDIT', amount: '1600.00', tendered: null },
        ],
      });
      expect(sale).toMatchObject({ kinds: ['CREDIT'], moneyOnly: true, creditOnly: false });
      const swap = await send(sale, [[0, '1']], {
        mode: 'EXCHANGE',
        given: [{ productUnitId: unitOf(bread, 'PCS').id, qty: '1' }],
      });
      expect(swap.status).toBe(422);
      const box = Number.parseFloat(await cash());

      const first = await giveBack(sale, [0, '1']);
      expect(first).toMatchObject({ creditTotal: '1300.00', difference: '0.00', receipt: null });
      expect(first.paymentNumber).toBeNull();
      expect((await finance.balance(customer.id)).balance).toBe('300.00');

      const second = await giveBack(sale, [0, '1']);
      expect(second).toMatchObject({ creditTotal: '300.00', difference: '1000.00' });
      expect(second.creditNoteNumber).toBeTruthy();
      expect(second.paymentNumber).toBeTruthy();
      expect((await finance.balance(customer.id)).balance).toBe('0.00');
      expect(Number.parseFloat(await cash())).toBe(box - 1000);
    });

    it('never pays back a partner voucher’s part', async () => {
      const partner = await partnersApi(central, actors.admin).customer({ name: 'Банк RR' });
      const today = businessDate();
      const batch = (
        await http()
          .post('/api/v1/pos/voucher-batches')
          .set(bearer(actors.admin))
          .set(idempotency())
          .send({
            kind: 'PARTNER',
            name: 'Ваучер RR',
            effect: 'AMOUNT',
            value: '5000',
            customerId: partner.id,
            qty: 1,
            validFrom: today,
            validTo: addDays(today, 30),
            note: null,
          })
          .expect(201)
      ).body as { codes: { id: number; code: string }[] };
      const code = batch.codes[0];
      const facts = confirmed();
      const sale = await sell([{ product: cola, qty: '5' }], {
        ebarimt: facts,
        tenders: [
          { kind: 'VOUCHER', amount: '5000.00', tendered: null, voucherCode: code?.code },
          { kind: 'CASH', amount: '1500.00', tendered: null },
        ],
        vouchers: [
          {
            voucherId: code?.id,
            code: code?.code,
            kind: 'PARTNER',
            face: '5000.00',
            amount: '5000.00',
          },
        ],
      });
      expect(sale).toMatchObject({ kinds: ['VOUCHER'], moneyOnly: true });
      expect(await giveBack(sale, [0, '1'])).toMatchObject({ difference: '1300.00' });
      const over = await send(sale, [[0, '1']]);
      expect(over.status).toBe(409);
      expect(over.body).toMatchObject({
        code: 'POS_RETURN_VOUCHER_PART',
        params: { refundable: '200.00' },
      });
      // The voucher was never on the receipt: what is left of the money is.
      await drain();
      expect(posapi.receiptPosts().at(-1)).toMatchObject({
        inactiveId: facts.ddtd,
        totalAmount: 200,
      });
    });

    it('gives a bonus card its points back before money, and takes the earned ones', async () => {
      const members = () => http();
      const member = (
        await members()
          .post('/api/v1/pos/loyalty-members')
          .set(bearer(actors.office))
          .set(idempotency())
          .send({ name: 'Карт RR', phone: '9911 4455', pin: '1234', gender: 'MALE' })
          .expect(201)
      ).body as { id: number };
      await members()
        .post(`/api/v1/pos/loyalty-members/${member.id}/adjust`)
        .set(bearer(actors.office))
        .set(idempotency())
        .send({ points: '1000', reason: 'Туршилт' })
        .expect(201);
      const balance = async () =>
        (
          await http()
            .get(`/api/v1/pos/loyalty-members/${member.id}`)
            .set(bearer(actors.office))
            .expect(200)
        ).body as { balance: string; lifetimeSpend: string };
      const sale = await sell([{ product: cola, qty: '3' }], {
        tenders: [
          { kind: 'POINTS', amount: '1000.00', tendered: null },
          { kind: 'CASH', amount: '2900.00', tendered: null },
        ],
        loyalty: {
          memberId: member.id,
          earnBase: '2900.00',
          percent: '1.00',
          earned: '29.00',
          spent: '1000.00',
          givenBack: '0.00',
          clawback: '0.00',
          spendDelta: '2900.00',
        },
      });
      expect(sale).toMatchObject({ kinds: ['LOYALTY'], moneyOnly: true });
      expect(await balance()).toMatchObject({ balance: '29.00', lifetimeSpend: '2900.00' });

      const before = await pointAccounts();
      const first = await giveBack(sale, [0, '1']);
      expect(first).toMatchObject({ pointsTotal: '1000.00', difference: '300.00' });
      const second = await giveBack(sale, [0, '2']);
      expect(second).toMatchObject({ pointsTotal: '0.00', difference: '2600.00' });
      // Everything is as before the sale: the spent points are back, the earned ones gone.
      expect(await balance()).toMatchObject({ balance: '1000.00', lifetimeSpend: '0.00' });
      // 1,000 points are owed again, 29 are not; the shift's close books what the sale earned.
      const after = await pointAccounts();
      expect(after.owed - before.owed).toBe(1000 - 29);
      expect(after.cost - before.cost).toBe(-29);
    });

    it('gives an expiry offer its goods back, and still exchanges them', async () => {
      const warehouse = await inventoryApi(central, actors.admin).warehouse('RRWH');
      const milk = await store.product('9813', 'Сүү', '1000', '30');
      const approval = await approveExpiry(central, actors.admin, {
        productId: milk.id,
        productUnitId: unitOf(milk, 'PCS').id,
        receiptWarehouseId: warehouse.id,
        warehouseId: store.store.id,
        channel: 'RETAIL',
        contextId: store.till.id,
        liableUserIds: [store.cashierId],
        qty: '10',
        costAmount: '1000',
        unitPrice: '55',
      });
      const offer = approval.commerce.markdowns[0];
      if (!offer) throw new Error('no offer');
      const sold = async () =>
        (
          await sql.query<{ qty: string }>(
            `SELECT qty_sold::numeric(14,3)::text AS qty FROM expiry_markdown_balances
              WHERE markdown_id = $1`,
            [offer.id],
          )
        ).rows[0]?.qty;
      const sale = await sell(
        [{ product: milk, qty: '4', unitPrice: '55' }],
        {},
        {},
        offer.barcode,
      );
      expect(sale).toMatchObject({ kinds: ['EXPIRY'], moneyOnly: false });
      expect(await sold()).toBe('4.000');
      expect(await giveBack(sale, [0, '1'])).toMatchObject({ difference: '55.00' });
      expect(await sold()).toBe('3.000');
      await send(sale, [[0, '1']], {
        mode: 'EXCHANGE',
        given: [{ productUnitId: unitOf(cola, 'PCS').id, qty: '1' }],
      }).expect(201);
      expect(await sold()).toBe('2.000');
    });
  });
});
