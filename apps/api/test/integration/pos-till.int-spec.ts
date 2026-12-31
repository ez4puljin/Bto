import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type {
  EdgeCartLine,
  EdgeLoginResponse,
  EdgePairResponse,
  EdgeParkedBasket,
  EdgeProductHit,
  EdgeQuickGroup,
  EdgeReceipt,
  EdgeReturnSale,
  EdgeSession,
  EdgeShiftSummary,
  EdgeSupervisor,
} from '@tugeel/shared/pos';
import { posReceiptBarcode } from '@tugeel/shared/pos';
import { EdgeShiftsService } from '../../src/edge/services/shifts.service';
import { SyncRunner } from '../../src/edge/services/sync.runner';
import { createHttpApp } from '../harness/apps';
import { type ProductJson, unitOf } from '../harness/catalog';
import { createEdgeApp, edgeDatabase, kioskApi } from '../harness/edge';
import { expectReconciled } from '../harness/inventory';
import { bearer, login, seedUser } from '../harness/identity';
import { posActors, posStore } from '../harness/pos';
import request from 'supertest';

/**
 * The till's tools against a real centre (ADR-0104): the admin's quick buttons in the snapshot,
 * voids approved by a supervisor's PIN and replayed to the centre's log, parked baskets kept per
 * till, a return found by its receipt number and refunded in cash, its stock posted back and the
 * shift's figures with the refund, and an edge as the store runs it refusing every return
 * (ADR-0416). The centre listens on a real port; the edge's timers are off.
 * Synthetic data only.
 */
describe('pos till tools', () => {
  let central: NestExpressApplication;
  let edge: NestExpressApplication;
  let store: Awaited<ReturnType<typeof posStore>>;
  let cola: ProductJson;
  let water: ProductJson;
  let kiosk: ReturnType<typeof kioskApi>;
  let sync: SyncRunner;
  let sold: EdgeReceipt;
  let refunded: EdgeReceipt;
  let edgeOptions: Parameters<typeof createEdgeApp>[0];

  const colaUnit = () => unitOf(cola, 'PCS').id;
  const waterUnit = () => unitOf(water, 'PCS').id;
  const supervisor = () => ({ supervisorUserId: store.supervisorId, pin: '654321' });
  const voidOf = (lines: EdgeCartLine[], approval: object | null, reason = 'LINE_REMOVED') =>
    kiosk.post('/voids', { clientId: randomUUID(), reason, lines, approval });

  beforeAll(async () => {
    central = await createHttpApp();
    await central.listen(0, '127.0.0.1');
    const port = (central.getHttpServer().address() as AddressInfo).port;
    const actors = await posActors(central);
    store = await posStore(central, actors.admin, 'PT');
    cola = await store.product('9311', 'Кола товч', '1000', '10');
    water = await store.product('9312', 'Ус товч', '500', '10');
    edgeOptions = {
      databaseUrl: await edgeDatabase(),
      centralUrl: `http://127.0.0.1:${port}`,
      nodeToken: store.edgeToken,
    };
    edge = await createEdgeApp(edgeOptions);
    kiosk = kioskApi(edge);
    sync = edge.get(SyncRunner);
  });
  afterAll(async () => {
    await edge?.close();
    await expectReconciled(central);
    await central?.close();
  });

  it('saves the quick buttons as one ordered set and refuses a unit twice in a group', async () => {
    const twice = await store.pos.setQuickButtons({
      groups: [
        {
          name: 'Ундаа',
          buttons: [
            { productUnitId: colaUnit(), label: null },
            { productUnitId: colaUnit(), label: 'Кола' },
          ],
        },
      ],
    });
    expect(twice.status).toBe(422);
    const saved = await store.pos
      .setQuickButtons({
        groups: [
          { name: 'Ундаа', buttons: [{ productUnitId: colaUnit(), label: 'Кола' }] },
          { name: 'Ус', buttons: [{ productUnitId: waterUnit(), label: null }] },
        ],
      })
      .expect(200);
    expect(saved.body).toEqual([
      expect.objectContaining({
        name: 'Ундаа',
        buttons: [
          expect.objectContaining({ productUnitId: colaUnit(), label: 'Кола', sellable: true }),
        ],
      }),
      expect.objectContaining({ name: 'Ус' }),
    ]);
    expect(await store.pos.quickButtons()).toEqual(saved.body);
  });

  it('pairs a till and shows the quick buttons and barcodes at today’s prices', async () => {
    expect(await sync.pullOnce()).toBe('changed');
    const code = (await store.pos.pairingCode(store.till.id).expect(200)).body as { code: string };
    const paired = (
      await kiosk.post('/pair', { tillCode: 'К1', pairingCode: code.code }).expect(200)
    ).body as EdgePairResponse;
    kiosk.setDevice(paired.deviceToken);
    const login = (
      await kiosk.post('/auth/pin', { userId: store.cashierId, pin: '123456' }).expect(200)
    ).body as EdgeLoginResponse;
    kiosk.setSession(login.token);
    const session = (await kiosk.get('/session').expect(200)).body as EdgeSession;
    expect(session.approvalRequired).toBe(true);
    await kiosk.post('/shifts/open', { openingFloat: '20000' }).expect(200);

    const groups = (await kiosk.get('/quick-buttons').expect(200)).body as EdgeQuickGroup[];
    expect(groups.map((group) => group.name)).toEqual(['Ундаа', 'Ус']);
    expect(groups[0]?.buttons[0]).toMatchObject({
      label: 'Кола',
      unitId: colaUnit(),
      product: { productId: cola.id, units: [expect.objectContaining({ price: '1300.00' })] },
    });
    const bySku = (await kiosk.get('/products/search?q=9311').expect(200)).body as EdgeProductHit[];
    expect(bySku[0]?.productId).toBe(cola.id);
    expect(bySku[0]?.units[0]?.barcodes).toEqual(expect.any(Array));
    const supervisors = (await kiosk.get('/supervisors').expect(200)).body as EdgeSupervisor[];
    expect(supervisors.map((entry) => entry.userId)).toEqual([store.supervisorId]);
  });

  it('logs a void only with a supervisor’s PIN and replays it to the centre', async () => {
    const lines = [{ productUnitId: colaUnit(), qty: '2' }];
    const none = await voidOf(lines, null).expect(403);
    expect(none.body).toMatchObject({ code: 'POS_SUPERVISOR_REQUIRED' });
    // A cashier is no supervisor, even with the right PIN.
    await voidOf(lines, { supervisorUserId: store.cashierId, pin: '123456' }).expect(403);
    const wrong = await voidOf(lines, { supervisorUserId: store.supervisorId, pin: '000000' });
    expect(wrong.status).toBe(401);
    const ok = await voidOf(lines, supervisor()).expect(200);
    expect(ok.body).toMatchObject({ approvedByName: expect.any(String) });

    expect(await sync.pushOnce()).toMatchObject({ state: 'sent', rejected: 0 });
    const log = await store.pos.voids({ tillId: store.till.id });
    expect(log).toMatchObject({ total: 1, sum: '2600.00' });
    expect(log.data[0]).toMatchObject({
      reason: 'LINE_REMOVED',
      tillCode: 'К1',
      cashierUserId: store.cashierId,
      approvedBy: store.supervisorId,
      total: '2600.00',
      lineCount: 1,
    });
    const detail = await store.pos.void(log.data[0]?.id as number);
    expect(detail.lines).toEqual([
      expect.objectContaining({ productSku: '9311', qty: '2', unitPrice: '1300.00' }),
    ]);
  });

  it('approves a void with a one-minute code, once, and the camera operator checks it (ADR-0270)', async () => {
    const organizer = await login(central, await seedUser(central, { roles: ['FLOOR_ORGANIZER'] }));
    const camera = await login(central, await seedUser(central, { roles: ['CCTV_OPERATOR'] }));
    const http = () => request(central.getHttpServer());
    const codeNow = async () =>
      (
        await http()
          .get('/api/v1/pos/approval-codes/current')
          .set(bearer(organizer.accessToken))
          .expect(200)
      ).body as { code: string; expiresAt: string };
    const first = await codeNow();
    expect(first.code).toMatch(/^[0-9]{6}$/);
    // The same code until it is used or its minute runs out.
    expect((await codeNow()).code).toBe(first.code);
    // A camera operator has no code of their own.
    await http()
      .get('/api/v1/pos/approval-codes/current')
      .set(bearer(camera.accessToken))
      .expect(403);

    const lines = [{ productUnitId: waterUnit(), qty: '1' }];
    const ok = await voidOf(lines, { code: first.code }, 'QTY_REDUCED').expect(200);
    expect(ok.body).toMatchObject({ approvedByName: expect.any(String) });
    // Used once: the same code is refused, and the next one is shown at once.
    const again = await voidOf(lines, { code: first.code }, 'QTY_REDUCED');
    expect(again.status).toBe(403);
    expect(again.body).toMatchObject({ code: 'POS_APPROVAL_CODE_INVALID' });
    expect((await codeNow()).code).not.toBe(first.code);
    // A return keeps the supervisor's PIN.
    const unused = await codeNow();
    await kiosk.post('/approvals/check', { code: unused.code }).expect(422);

    await sync.pushOnce();
    const log = await store.pos.voids({ reason: 'QTY_REDUCED' });
    const voided = log.data[0] as { id: number; approvedBy: number; reviewedBy: number | null };
    expect(voided).toMatchObject({ approvedBy: expect.any(Number), reviewedBy: null });
    expect(voided.approvedBy).not.toBe(store.supervisorId);

    const pending = (
      await http()
        .get('/api/v1/pos/void-reviews?reviewed=false')
        .set(bearer(camera.accessToken))
        .expect(200)
    ).body as { data: { id: number; lines: unknown[] }[] };
    const listed = pending.data.find((entry) => entry.id === voided.id);
    expect(listed?.lines).toEqual([expect.objectContaining({ qty: '1' })]);
    // ADR-0304: a check says what was found and a few words on it; neither may be left out.
    await http()
      .post(`/api/v1/pos/void-reviews/${voided.id}`)
      .set(bearer(camera.accessToken))
      .send({})
      .expect(422);
    await http()
      .post(`/api/v1/pos/void-reviews/${voided.id}`)
      .set(bearer(camera.accessToken))
      .send({ outcome: 'OK', note: '   ' })
      .expect(422);
    const checked = (
      await http()
        .post(`/api/v1/pos/void-reviews/${voided.id}`)
        .set(bearer(camera.accessToken))
        .send({ outcome: 'ISSUE', note: ' Бараа сагсанд үлдсэн ' })
        .expect(200)
    ).body as { reviewedBy: number; reviewedByName: string; reviewedAt: string };
    expect(checked).toMatchObject({
      reviewedByName: expect.any(String),
      reviewedAt: expect.any(String),
      reviewOutcome: 'ISSUE',
      reviewNote: 'Бараа сагсанд үлдсэн',
    });
    // Checked once: a second check keeps the first operator and words; a supervisor may not check.
    const repeat = (
      await http()
        .post(`/api/v1/pos/void-reviews/${voided.id}`)
        .set(bearer(camera.accessToken))
        .send({ outcome: 'OK', note: 'Асуудалгүй' })
        .expect(200)
    ).body as { reviewOutcome: string };
    expect(repeat.reviewOutcome).toBe('ISSUE');
    await http().get('/api/v1/pos/void-reviews').set(bearer(organizer.accessToken)).expect(403);
    const done = (
      await http()
        .get('/api/v1/pos/void-reviews?reviewed=true')
        .set(bearer(camera.accessToken))
        .expect(200)
    ).body as { data: { id: number; reviewedBy: number }[] };
    expect(done.data.find((entry) => entry.id === voided.id)?.reviewedBy).toBe(checked.reviewedBy);
  });

  it('shows a senior cashier their void code on the till’s menu, and only them (ADR-0294)', async () => {
    // A cashier who is not «Ахлах касс» has no menu entry and no code.
    let session = (await kiosk.get('/session').expect(200)).body as EdgeSession;
    expect(session.cashier.approvalCodes).toBe(false);
    await kiosk.get('/approval-code').expect(403);

    const ticked = await store.pos.setSenior(store.cashierId, true).expect(200);
    expect(ticked.body).toMatchObject({ senior: true, seniorByPosition: false });
    // The supervisor's position already gives the code: shown, and the tick cannot take it.
    const cashiers = (await store.pos.cashiers()) as {
      userId: number;
      senior: boolean;
      seniorByPosition: boolean;
    }[];
    expect(cashiers.find((row) => row.userId === store.supervisorId)).toMatchObject({
      senior: true,
      seniorByPosition: true,
    });

    expect(await sync.pullOnce()).toBe('changed');
    session = (await kiosk.get('/session').expect(200)).body as EdgeSession;
    expect(session.cashier.approvalCodes).toBe(true);
    const shown = (await kiosk.get('/approval-code').expect(200)).body as {
      code: string;
      expiresAt: string;
    };
    expect(shown.code).toMatch(/^[0-9]{6}$/);
    expect((await kiosk.get('/approval-code').expect(200)).body).toMatchObject({
      code: shown.code,
    });
    // The code is the senior cashier's own: a void approved by it names them.
    const lines = [{ productUnitId: colaUnit(), qty: '1' }];
    const ok = await voidOf(lines, { code: shown.code }).expect(200);
    expect(ok.body).toMatchObject({ approvedByName: expect.any(String) });
    expect(
      ((await kiosk.get('/approval-code').expect(200)).body as { code: string }).code,
    ).not.toBe(shown.code);

    // Untick: the till stops showing the code, and the centre refuses one even before the pull.
    await store.pos.setSenior(store.cashierId, false).expect(200);
    await kiosk.get('/approval-code').expect(403);
    expect(await sync.pullOnce()).toBe('changed');
    session = (await kiosk.get('/session').expect(200)).body as EdgeSession;
    expect(session.cashier.approvalCodes).toBe(false);
  });

  it('takes a senior cashier’s code only at their own tills; the floor organiser’s everywhere (ADR-0332)', async () => {
    const http = () => request(central.getHttpServer());
    const seniorUser = await seedUser(central, { roles: ['POS_SUPERVISOR'] });
    await store.pos.setPin(seniorUser.id, '246810').expect(200);
    const senior = await login(central, seniorUser);
    const codeOf = async (token: string) =>
      (
        (await http().get('/api/v1/pos/approval-codes/current').set(bearer(token)).expect(200))
          .body as { code: string }
      ).code;
    const other = (
      await store.pos
        .createTill({
          edgeNodeId: store.node.id,
          code: 'КА',
          name: 'Архины касс',
          warehouseId: store.store.id,
        })
        .expect(201)
    ).body as { id: number };
    await store.pos.setCashierTills(seniorUser.id, [other.id]).expect(200);
    const lines = [{ productUnitId: colaUnit(), qty: '1' }];

    // Another till's senior cashier: refused here, and the code is not spent.
    const code = await codeOf(senior.accessToken);
    const refused = await voidOf(lines, { code });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: 'POS_APPROVAL_CODE_NOT_HERE' });
    expect(await codeOf(senior.accessToken)).toBe(code);

    // Their own till: taken.
    await store.pos.setCashierTills(seniorUser.id, [other.id, store.till.id]).expect(200);
    await voidOf(lines, { code }).expect(200);

    // The floor organiser, tied to no till, approves at every till.
    const organizer = await login(central, await seedUser(central, { roles: ['FLOOR_ORGANIZER'] }));
    await voidOf(lines, { code: await codeOf(organizer.accessToken) }).expect(200);
  });

  it('never locks a till on a barcode that became a quantity (owner 2026-12-31)', async () => {
    for (const qty of ['4712192013', '122090113456789']) {
      const lines = [
        { productUnitId: colaUnit(), qty },
        { productUnitId: waterUnit(), qty: '2' },
      ];
      // Still priced, so the rest of the cart reads on; neither parked nor sold.
      await kiosk.post('/quote', { lines }).expect(200);
      const park = await kiosk.post('/parked', { clientId: randomUUID(), lines }).expect(422);
      expect(park.body).toMatchObject({ code: 'VALIDATION_FAILED' });
      // Taken off like any line, and logged as the one piece it was.
      await voidOf(lines, null, 'CART_CANCELLED').expect(403);
      await voidOf(lines, supervisor(), 'CART_CANCELLED').expect(200);
    }
    expect(await sync.pushOnce()).toMatchObject({ state: 'sent', rejected: 0 });
    const log = await store.pos.voids({ reason: 'CART_CANCELLED' });
    expect(log.data.map((row) => row.total)).toEqual(['2600.00', '2600.00']);
  });

  it('parks baskets on their till, resumes one and cancels the other as a void', async () => {
    const first = (
      await kiosk
        .post('/parked', {
          clientId: randomUUID(),
          lines: [{ productUnitId: colaUnit(), qty: '1' }],
        })
        .expect(200)
    ).body as EdgeParkedBasket;
    expect(first).toMatchObject({ itemCount: 1, total: '1300.00', preview: 'Кола товч' });
    const second = (
      await kiosk
        .post('/parked', {
          clientId: randomUUID(),
          lines: [{ productUnitId: waterUnit(), qty: '3' }],
        })
        .expect(200)
    ).body as EdgeParkedBasket;
    expect(((await kiosk.get('/parked').expect(200)).body as EdgeParkedBasket[]).length).toBe(2);

    const lines = (await kiosk.post(`/parked/${first.clientId}/resume`, {}).expect(200))
      .body as EdgeCartLine[];
    expect(lines).toEqual([{ productUnitId: colaUnit(), qty: '1' }]);
    await kiosk.post(`/parked/${first.clientId}/resume`, {}).expect(404);

    await kiosk.post(`/parked/${second.clientId}/discard`, { approval: null }).expect(403);
    await kiosk.post(`/parked/${second.clientId}/discard`, { approval: supervisor() }).expect(204);
    expect((await kiosk.get('/parked').expect(200)).body).toEqual([]);
    await sync.pushOnce();
    const cancelled = await store.pos.voids({ reason: 'CART_CANCELLED' });
    expect(cancelled.data[0]).toMatchObject({ total: '1950.00', approvedBy: store.supervisorId });
  });

  it('returns part of a sale by its receipt number, refunded in cash', async () => {
    sold = (
      await kiosk
        .post('/sales', {
          clientId: randomUUID(),
          lines: [{ productUnitId: colaUnit(), qty: '3' }],
          tenders: [{ kind: 'CASH', amount: '3900', tendered: '5000' }],
        })
        .expect(200)
    ).body.receipt as EdgeReceipt;
    // Typed on a Latin keyboard: «K1-…» still finds till К1's receipt.
    const latin = sold.number.replace('К', 'K');
    const found = (await kiosk.get(`/returns/sale?number=${encodeURIComponent(latin)}`).expect(200))
      .body as EdgeReturnSale;
    // ADR-0142: the receipt's barcode (the till's id, the day, the number) finds it too.
    const barcode = posReceiptBarcode(store.till.id, sold.number);
    expect(barcode).toMatch(/^993[0-9]{15}$/);
    const scanned = (await kiosk.get(`/returns/sale?number=${barcode ?? ''}`).expect(200))
      .body as EdgeReturnSale;
    expect(scanned.clientId).toBe(sold.clientId);
    expect(found).toMatchObject({
      clientId: sold.clientId,
      withinWindow: true,
      lines: [expect.objectContaining({ lineNo: 1, qty: '3', returnable: '3' })],
    });
    const body = (qty: string, approval: object | null) => ({
      clientId: randomUUID(),
      refundsSaleClientId: sold.clientId,
      lines: [{ refundsLineNo: 1, qty, damaged: false }],
      approval,
    });
    await kiosk.post('/returns', body('1', null)).expect(403);
    const refund = (await kiosk.post('/returns', body('2', supervisor())).expect(200)).body
      .receipt as EdgeReceipt;
    refunded = refund;
    expect(refund).toMatchObject({
      kind: 'RETURN',
      refundsNumber: sold.number,
      total: '2600.00',
      tenders: [{ kind: 'CASH', amount: '2600.00', tendered: null }],
    });
    const over = await kiosk.post('/returns', body('2', supervisor())).expect(422);
    expect(over.body).toMatchObject({ code: 'POS_RETURN_EXCEEDS', params: { remaining: '1' } });
    const again = (await kiosk.get(`/returns/sale?number=${encodeURIComponent(sold.number)}`))
      .body as EdgeReturnSale;
    expect(again.lines[0]?.returnable).toBe('1');

    const session = (await kiosk.get('/session').expect(200)).body as EdgeSession;
    expect(session.shift).toMatchObject({
      salesCount: 1,
      cashSales: '3900.00',
      returnsCount: 1,
      cashRefunds: '2600.00',
      expectedCash: '21300.00',
    });

    expect(await sync.pushOnce()).toMatchObject({ state: 'sent', rejected: 0 });
    const sales = await store.pos.sales({ tillId: store.till.id, kind: 'RETURN' });
    expect(sales.data[0]).toMatchObject({
      number: refund.number,
      total: '2600.00',
      cashAmount: '2600.00',
      refundsSaleId: expect.any(Number),
    });
  });

  it('lets the camera operator check today’s sales against the quota (ADR-0343)', async () => {
    const camera = await login(central, await seedUser(central, { roles: ['CCTV_OPERATOR'] }));
    const organizer = await login(central, await seedUser(central, { roles: ['FLOOR_ORGANIZER'] }));
    const http = () => request(central.getHttpServer());
    const overview = async () =>
      (
        await http()
          .get('/api/v1/pos/sale-reviews/overview?day=TODAY')
          .set(bearer(camera.accessToken))
          .expect(200)
      ).body as {
        highFrom: string;
        reviewedCount: number;
        low: { reviewed: number; target: number; available: number };
        high: { target: number };
        tills: { id: number }[];
      };
    const before = await overview();
    expect(before).toMatchObject({ highFrom: '100000.00', high: { target: 10 } });
    expect(before.low.target).toBe(30);
    expect(before.tills.map((till) => till.id)).toContain(store.till.id);

    const listed = (
      await http()
        .get(`/api/v1/pos/sale-reviews?day=TODAY&tillId=${store.till.id}&reviewed=false&band=LOW`)
        .set(bearer(camera.accessToken))
        .expect(200)
    ).body as { data: { id: number; number: string; total: string; band: string }[] };
    const row = listed.data.find((entry) => entry.number === sold.number);
    expect(row).toMatchObject({ total: '3900.00', band: 'LOW' });
    // The largest first.
    const totals = listed.data.map((entry) => entry.total);
    expect([...totals].sort((a, b) => Number(b) - Number(a))).toEqual(totals);

    const detail = (
      await http()
        .get(`/api/v1/pos/sale-reviews/${row?.id ?? 0}`)
        .set(bearer(camera.accessToken))
        .expect(200)
    ).body as { lines: unknown[]; tenders: unknown[]; reviewOutcome: string | null };
    expect(detail.lines).toEqual([expect.objectContaining({ qty: '3', productName: 'Кола товч' })]);
    expect(detail.tenders).toEqual([
      expect.objectContaining({ kind: 'CASH', amount: '3900.00', tendered: '5000.00' }),
    ]);
    expect(detail.reviewOutcome).toBeNull();

    await http()
      .post(`/api/v1/pos/sale-reviews/${row?.id ?? 0}`)
      .set(bearer(camera.accessToken))
      .send({ outcome: 'OK', note: '  ' })
      .expect(422);
    const checked = (
      await http()
        .post(`/api/v1/pos/sale-reviews/${row?.id ?? 0}`)
        .set(bearer(camera.accessToken))
        .send({ outcome: 'OK', note: ' Бүгдийг уншуулсан ' })
        .expect(200)
    ).body as { reviewOutcome: string; reviewNote: string; reviewedByName: string };
    expect(checked).toMatchObject({ reviewOutcome: 'OK', reviewNote: 'Бүгдийг уншуулсан' });
    // Once: a second check keeps the first.
    const repeat = (
      await http()
        .post(`/api/v1/pos/sale-reviews/${row?.id ?? 0}`)
        .set(bearer(camera.accessToken))
        .send({ outcome: 'ISSUE', note: 'Өөр' })
        .expect(200)
    ).body as { reviewOutcome: string };
    expect(repeat.reviewOutcome).toBe('OK');
    const after = await overview();
    expect(after.low.reviewed).toBe(before.low.reviewed + 1);
    expect(after.reviewedCount).toBe(before.reviewedCount + 1);
    const done = (
      await http()
        .get('/api/v1/pos/sale-reviews?day=TODAY&reviewed=true&sort=TIME')
        .set(bearer(camera.accessToken))
        .expect(200)
    ).body as { data: { id: number }[] };
    expect(done.data.map((entry) => entry.id)).toContain(row?.id);
    await http()
      .get('/api/v1/pos/sale-reviews?day=TODAY')
      .set(bearer(organizer.accessToken))
      .expect(403);

    // Owner 2026-12-14: the admin sets the quota and the boundary on «Посын тохиргоо».
    const admin = await login(central, await seedUser(central, { roles: ['ADMIN'] }));
    const save = (body: Record<string, unknown>) =>
      http().put('/api/v1/pos/settings').set(bearer(admin.accessToken)).send(body);
    await save({ saleReviewLowDaily: 501 }).expect(422);
    await save({ saleReviewHighFrom: '0' }).expect(422);
    await save({ saleReviewHighFrom: '2500.5' }).expect(422);
    await save({ saleReviewHighDaily: 12 }).set(bearer(camera.accessToken)).expect(403);
    const saved = (
      await save({
        saleReviewHighDaily: 12,
        saleReviewLowDaily: 0,
        saleReviewHighFrom: '3000',
      }).expect(200)
    ).body as { saleReviewHighFrom: string; saleReviewHighDaily: number };
    expect(saved).toMatchObject({ saleReviewHighFrom: '3000.00', saleReviewHighDaily: 12 });
    const changed = await overview();
    expect(changed).toMatchObject({ highFrom: '3000.00', high: { target: 12 } });
    expect(changed.low.target).toBe(0);
    const high = (
      await http()
        .get(`/api/v1/pos/sale-reviews?day=TODAY&tillId=${store.till.id}&band=HIGH`)
        .set(bearer(camera.accessToken))
        .expect(200)
    ).body as { data: { id: number; band: string }[] };
    expect(high.data).toContainEqual(expect.objectContaining({ id: row?.id, band: 'HIGH' }));
    await save({
      saleReviewHighDaily: 10,
      saleReviewLowDaily: 30,
      saleReviewHighFrom: '100000',
    }).expect(200);
  });

  it('closes the shift with the refund out of the drawer, as the centre counts it', async () => {
    const closed = (
      await kiosk
        .post('/shifts/close', { countedCash: '21300', floatKept: '20000', note: null })
        .expect(200)
    ).body as EdgeShiftSummary;
    expect(closed).toMatchObject({ status: 'CLOSED', variance: '0.00' });
    expect(await sync.pushOnce()).toMatchObject({ state: 'sent', rejected: 0 });
    const shifts = await store.pos.shifts({ tillId: store.till.id });
    expect(shifts.data[0]).toMatchObject({
      status: 'CLOSED',
      cashRefunds: '2600.00',
      expectedCash: '21300.00',
      variance: '0.00',
    });
  });

  it('closes a shift left past its day by itself, without a count (ADR-0346)', async () => {
    const opened = (await kiosk.post('/shifts/open', { openingFloat: '0' }).expect(200))
      .body as EdgeShiftSummary;
    const shifts = edge.get(EdgeShiftsService);
    // Today the shift is the till's own: nothing to close.
    expect(await shifts.closeStale()).toBe(0);
    // Two days on, the till quiet: closed at the last second of its day, with no count.
    expect(await shifts.closeStale(new Date(Date.now() + 2 * 86_400_000))).toBe(1);
    expect(await shifts.closeStale(new Date(Date.now() + 2 * 86_400_000))).toBe(0);
    const session = (await kiosk.get('/session').expect(200)).body as EdgeSession;
    expect(session.shift).toBeNull();
    expect(await sync.pushOnce()).toMatchObject({ state: 'sent', rejected: 0 });
    const centre = await store.pos.shifts({ tillId: store.till.id });
    expect(centre.data[0]).toMatchObject({
      number: opened.number,
      status: 'CLOSED',
      expectedCash: '0.00',
      variance: '0.00',
    });
  });

  it('refuses every return on the edge the store runs (ADR-0416)', async () => {
    await edge.close();
    edge = await createEdgeApp({ ...edgeOptions, tillReturns: false });
    const till = kioskApi(edge);
    const code = (await store.pos.pairingCode(store.till.id).expect(200)).body as { code: string };
    const paired = (
      await till.post('/pair', { tillCode: 'К1', pairingCode: code.code }).expect(200)
    ).body as EdgePairResponse;
    till.setDevice(paired.deviceToken);
    const login = (
      await till.post('/auth/pin', { userId: store.cashierId, pin: '123456' }).expect(200)
    ).body as EdgeLoginResponse;
    till.setSession(login.token);
    await till.post('/shifts/open', { openingFloat: '0' }).expect(200);

    const found = await till.get(`/returns/sale?number=${encodeURIComponent(sold.number)}`);
    expect(found.status).toBe(403);
    expect(found.body).toMatchObject({ code: 'POS_TILL_RETURNS_OFF' });
    const body = {
      clientId: randomUUID(),
      refundsSaleClientId: sold.clientId,
      lines: [{ refundsLineNo: 1, qty: '1', damaged: false }],
      approval: supervisor(),
    };
    const refused = await till.post('/returns', body).expect(403);
    expect(refused.body).toMatchObject({ code: 'POS_TILL_RETURNS_OFF' });
    const session = (await till.get('/session').expect(200)).body as EdgeSession;
    expect(session.shift).toMatchObject({ returnsCount: 0, cashRefunds: '0.00' });

    // A return done before the change still answers its own receipt when the kiosk asks again.
    const replay = await till.post('/returns', { ...body, clientId: refunded.clientId });
    expect(replay.status).toBe(200);
    expect((replay.body as { receipt: EdgeReceipt }).receipt.number).toBe(refunded.number);
    // The sale itself is as it was, for the office to return.
    const left = await store.pos.sales({ tillId: store.till.id, kind: 'RETURN' });
    expect(left.data).toHaveLength(1);
  });
});
