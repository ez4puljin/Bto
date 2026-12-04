import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type {
  EdgeLoginResponse,
  EdgePairResponse,
  EdgeReceipt,
  EdgeShiftSummary,
} from '@tugeel/shared/pos';
import { and, eq } from 'drizzle-orm';
import { EDGE_DB, type EdgeDb } from '../../src/edge/db/edge-db';
import { edgeOutbox } from '../../src/edge/db/schema';
import { OutboxService, SHIFT_HEAL_LIMIT } from '../../src/edge/services/outbox.service';
import { SyncRunner } from '../../src/edge/services/sync.runner';
import { createHttpApp } from '../harness/apps';
import { type ProductJson, unitOf } from '../harness/catalog';
import { createEdgeApp, edgeDatabase, kioskApi } from '../harness/edge';
import { expectReconciled } from '../harness/inventory';
import { posActors, posStore } from '../harness/pos';

/**
 * ADR-0284: a till whose shift the centre does not know (the centre's data was cleared, as on
 * 2026-12-01, or the shift's own event was lost) heals itself: the centre's refusal of a sale for a
 * missing shift sends the shift again and the sale after it, the receipt's status after the sale,
 * and the refusal leaves the admin's list. The edge's timers are off; the test drives the push.
 * Synthetic data only.
 */
describe('pos edge: a shift the centre does not know', () => {
  let central: NestExpressApplication;
  let edge: NestExpressApplication;
  let store: Awaited<ReturnType<typeof posStore>>;
  let cola: ProductJson;
  let kiosk: ReturnType<typeof kioskApi>;
  let sync: SyncRunner;
  let db: EdgeDb;
  let shift: EdgeShiftSummary;

  const colaUnit = () => unitOf(cola, 'PCS').id;
  const sellOne = async () =>
    (
      await kiosk
        .post('/sales', {
          clientId: randomUUID(),
          lines: [{ productUnitId: colaUnit(), qty: '1' }],
          tenders: [{ kind: 'CASH', amount: '1300' }],
        })
        .expect(200)
    ).body.receipt as EdgeReceipt;
  /** The centre "forgets" the shift: its event counts as sent although the centre never had it. */
  const loseShiftEvent = async (clientId: string) => {
    await db
      .update(edgeOutbox)
      .set({ status: 'SENT', sentAt: new Date() })
      .where(and(eq(edgeOutbox.kind, 'SHIFT_OPENED'), eq(edgeOutbox.clientId, clientId)));
  };

  beforeAll(async () => {
    central = await createHttpApp();
    await central.listen(0, '127.0.0.1');
    const port = (central.getHttpServer().address() as AddressInfo).port;
    const actors = await posActors(central);
    store = await posStore(central, actors.admin, 'SH');
    cola = await store.product('9401', 'Кола ээлж', '1000', '10');
    edge = await createEdgeApp({
      databaseUrl: await edgeDatabase(),
      centralUrl: `http://127.0.0.1:${port}`,
      nodeToken: store.edgeToken,
    });
    kiosk = kioskApi(edge);
    sync = edge.get(SyncRunner);
    db = edge.get<EdgeDb>(EDGE_DB);
    expect(await sync.pullOnce()).toBe('changed');
    const issued = (await store.pos.pairingCode(store.till.id).expect(200)).body as {
      code: string;
    };
    const paired = (
      await kiosk.post('/pair', { tillCode: 'К1', pairingCode: issued.code }).expect(200)
    ).body as EdgePairResponse;
    kiosk.setDevice(paired.deviceToken);
    const login = (
      await kiosk.post('/auth/pin', { userId: store.cashierId, pin: '123456' }).expect(200)
    ).body as EdgeLoginResponse;
    kiosk.setSession(login.token);
    // The till's binding goes to the centre first, so each test sees only its own documents.
    expect(await sync.pushOnce()).toMatchObject({ state: 'sent', rejected: 0 });
    expect(await sync.pushOnce()).toEqual({ state: 'idle' });
  });
  afterAll(async () => {
    await edge?.close();
    await expectReconciled(central);
    await central?.close();
  });

  it('sends the shift again with a sale the centre refused for it, and the sale goes in', async () => {
    shift = (await kiosk.post('/shifts/open', { openingFloat: '20000' }).expect(200))
      .body as EdgeShiftSummary;
    await loseShiftEvent(shift.clientId);
    const sale = await sellOne();
    // The centre refuses the sale (MISSING shift); the edge queues the shift and the sale again.
    expect(await sync.pushOnce()).toEqual({ state: 'sent', applied: 0, rejected: 1 });
    expect(await edge.get(OutboxService).counts()).toEqual({ pending: 2, rejected: 0 });
    const refused = await store.pos.rejections();
    expect(refused.data).toEqual(
      expect.arrayContaining([expect.objectContaining({ clientId: sale.clientId })]),
    );
    // Next round: the shift first, then the sale.
    expect(await sync.pushOnce()).toEqual({ state: 'sent', applied: 2, rejected: 0 });
    expect(await edge.get(OutboxService).counts()).toEqual({ pending: 0, rejected: 0 });
    const sales = await store.pos.sales({ tillId: store.till.id });
    expect(sales.data.find((row) => row.number === sale.number)).toMatchObject({
      total: '1300.00',
    });
    const shifts = await store.pos.shifts({ tillId: store.till.id });
    expect(shifts.data.find((row) => row.number === shift.number)).toMatchObject({
      status: 'OPEN',
    });
    // The refusal is answered: it leaves the list of what waits for the admin.
    const after = await store.pos.rejections();
    expect(
      after.data.find((row) => row.clientId === sale.clientId)?.replayedAt ?? null,
    ).not.toBeNull();
  });

  it('heals a refusal kept from before, when the edge starts', async () => {
    const sale = await sellOne();
    // As an older edge left it: refused for the shift's state, nothing queued again.
    await db
      .update(edgeOutbox)
      .set({ status: 'REJECTED', code: 'POS_SHIFT_STATE_INVALID', attempts: 1 })
      .where(and(eq(edgeOutbox.kind, 'SALE'), eq(edgeOutbox.clientId, sale.clientId)));
    await edge.get(OutboxService).onApplicationBootstrap();
    expect(await edge.get(OutboxService).counts()).toEqual({ pending: 2, rejected: 0 });
    // The shift is known now: it answers DUPLICATE, the sale goes in.
    expect(await sync.pushOnce()).toEqual({ state: 'sent', applied: 2, rejected: 0 });
    const sales = await store.pos.sales({ tillId: store.till.id });
    expect(sales.data.find((row) => row.number === sale.number)).toBeDefined();
  });

  it('gives up after a few tries and leaves the document for the admin', async () => {
    const sale = await sellOne();
    await db
      .update(edgeOutbox)
      .set({ status: 'REJECTED', code: 'POS_SHIFT_STATE_INVALID', attempts: SHIFT_HEAL_LIMIT })
      .where(and(eq(edgeOutbox.kind, 'SALE'), eq(edgeOutbox.clientId, sale.clientId)));
    await edge.get(OutboxService).onApplicationBootstrap();
    expect(await edge.get(OutboxService).counts()).toEqual({ pending: 0, rejected: 1 });
  });
});
