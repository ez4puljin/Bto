import type { NestExpressApplication } from '@nestjs/platform-express';
import { connectAs, createHttpApp } from '../harness/apps';
import { financeApi } from '../harness/finance';
import { seedUser } from '../harness/identity';
import { inventoryApi } from '../harness/inventory';
import { type EdgeNodeJson, posActors, posApi, type TillJson } from '../harness/pos';

/**
 * The admin's half of the POS (ADR-0063 #2, #6, #8): the store's settings, the edge nodes and
 * their tokens, the tills, the cashiers and their PINs, and who may do what.
 */
describe('pos admin', () => {
  let app: NestExpressApplication;
  let actors: Awaited<ReturnType<typeof posActors>>;
  let storeId: number;
  let wholesaleId: number;

  beforeAll(async () => {
    app = await createHttpApp();
    actors = await posActors(app);
    const inventory = inventoryApi(app, actors.admin);
    storeId = (await inventory.warehouse('PADS', 'STORE')).id;
    wholesaleId = (await inventory.warehouse('PADW')).id;
  });
  afterAll(async () => {
    await app.close();
  });

  it('keeps the settings on one row and wants a STORE warehouse and a cash box', async () => {
    const admin = posApi(app, actors.admin);
    expect(await admin.settings()).toMatchObject({
      storeWarehouseId: null,
      returnWindowDays: 14,
      snapshotIntervalSec: 60,
      supervisorRequired: true,
    });
    await admin.setSettings({ storeWarehouseId: wholesaleId }).expect(422);
    const saved = (
      await admin.setSettings({ storeWarehouseId: storeId, returnWindowDays: 7 }).expect(200)
    ).body as Record<string, unknown>;
    expect(saved).toMatchObject({ storeWarehouseId: storeId, returnWindowDays: 7 });
    await admin.setSettings({ returnWindowDays: 400 }).expect(422);
    // The office reads, the office does not change.
    expect(await posApi(app, actors.office).settings()).toMatchObject({ returnWindowDays: 7 });
    await posApi(app, actors.office).setSettings({ returnWindowDays: 3 }).expect(403);
    await posApi(app, actors.warehouse)
      .http()
      .get('/api/v1/pos/settings')
      .set(posApi(app, actors.warehouse).auth)
      .expect(403);
  });

  it('registers an edge node, issues its token once and lets only that token in', async () => {
    const admin = posApi(app, actors.admin);
    const node = (await admin.createNode({ code: 'sm9', name: 'Дэлгүүр' }).expect(201))
      .body as EdgeNodeJson;
    expect(node).toMatchObject({ code: 'SM9', tokenPrefix: null, status: 'ACTIVE' });
    await admin.createNode({ code: 'SM9', name: 'Давхар' }).expect(409);
    const first = await admin.issueToken(node.id);
    expect(first.token).toMatch(new RegExp(`^tgs_${node.id}_[A-Za-z0-9_-]{32,}$`));
    const beat = (
      await admin
        .heartbeat(first.token, { appVersion: '1.0.0', backlog: 3, clockSkewMs: 120 })
        .expect(200)
    ).body as { edgeNodeId: number; code: string; settings: { storeWarehouseId: number } };
    expect(beat).toMatchObject({ edgeNodeId: node.id, code: 'SM9' });
    expect(beat.settings.storeWarehouseId).toBe(storeId);
    const listed = (await admin.nodes()).find((row) => row.id === node.id);
    expect(listed).toMatchObject({ backlog: 3, tokenPrefix: first.prefix });
    expect(listed?.lastSeenAt).not.toBeNull();
    // A new token replaces the old one.
    const second = await admin.issueToken(node.id);
    await admin.heartbeat(first.token, { backlog: 0 }).expect(401);
    await admin.heartbeat(second.token, { backlog: 0 }).expect(200);
    // An inactive node is refused.
    await admin.updateNode(node.id, { status: 'INACTIVE' }).expect(200);
    await admin.heartbeat(second.token, { backlog: 0 }).expect(401);
    await admin.updateNode(node.id, { status: 'ACTIVE' }).expect(200);
    await posApi(app, actors.office).createNode({ code: 'SM8', name: 'x' }).expect(403);
  });

  it('links a new edge with a one-time code: a fresh token and the PIN key, five wrong tries void it', async () => {
    const admin = posApi(app, actors.admin);
    const node = (await admin.createNode({ code: 'LNK1', name: 'Холбох' }).expect(201))
      .body as EdgeNodeJson;
    const old = await admin.issueToken(node.id);
    const linkCode = (path: number) =>
      admin.http().post(`/api/v1/pos/edge-nodes/${path}/link-code`).set(admin.auth);
    // Only a manager issues a code.
    await posApi(app, actors.office)
      .http()
      .post(`/api/v1/pos/edge-nodes/${node.id}/link-code`)
      .set(posApi(app, actors.office).auth)
      .expect(403);
    const issued = (await linkCode(node.id).expect(200)).body as { code: string };
    expect(issued.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const link = (body: { nodeCode: string; linkCode: string }) =>
      admin.http().post('/api/v1/pos/edge-link').send(body);
    // No session needed; a wrong code is refused, and so is an unknown node.
    await link({ nodeCode: 'LNK1', linkCode: 'AAAA-AAAA' }).expect(422);
    await link({ nodeCode: 'NOPE', linkCode: issued.code }).expect(422);
    // Typed in lower case without the dash, it links: a new token, the old one is gone.
    const linked = (
      await link({ nodeCode: 'lnk1', linkCode: issued.code.replace('-', '').toLowerCase() }).expect(
        200,
      )
    ).body as { nodeId: number; nodeCode: string; token: string; pinPepper: string };
    expect(linked).toMatchObject({ nodeId: node.id, nodeCode: 'LNK1' });
    expect(linked.pinPepper.length).toBeGreaterThanOrEqual(32);
    await admin.heartbeat(old.token, { backlog: 0 }).expect(401);
    await admin.heartbeat(linked.token, { backlog: 0 }).expect(200);
    // The code is spent.
    await link({ nodeCode: 'LNK1', linkCode: issued.code }).expect(422);
    // Five wrong tries void a code in force: the right one no longer works.
    const second = (await linkCode(node.id).expect(200)).body as { code: string };
    for (let i = 0; i < 5; i++) {
      await link({ nodeCode: 'LNK1', linkCode: 'BBBB-BBBB' }).expect(422);
    }
    await link({ nodeCode: 'LNK1', linkCode: second.code }).expect(422);
    await admin.heartbeat(linked.token, { backlog: 0 }).expect(200);
    // An inactive node issues no code.
    await admin.updateNode(node.id, { status: 'INACTIVE' }).expect(200);
    await linkCode(node.id).expect(422);
  });

  it('keeps tills per node with their printers and hands out pairing codes', async () => {
    const admin = posApi(app, actors.admin);
    const node = (await admin.createNode({ code: 'SM7', name: 'Дэлгүүр 7' }).expect(201))
      .body as EdgeNodeJson;
    const till = (
      await admin
        .createTill({
          edgeNodeId: node.id,
          warehouseId: storeId,
          code: ' к3 ',
          name: 'Касс 3',
          printerHost: '192.168.1.33',
        })
        .expect(201)
    ).body as TillJson;
    expect(till).toMatchObject({ code: 'К3', printerHost: '192.168.1.33', printerPort: 9100 });
    await admin
      .createTill({
        edgeNodeId: node.id,
        warehouseId: storeId,
        code: 'К3',
        name: 'Давхар',
        printerHost: null,
      })
      .expect(409);
    await admin
      .createTill({
        edgeNodeId: node.id,
        warehouseId: storeId,
        code: 'касс 3',
        name: 'x',
        printerHost: null,
      })
      .expect(422);
    const updated = (
      await admin
        .updateTill(till.id, { printerHost: null, printerPort: 9101, status: 'INACTIVE' })
        .expect(200)
    ).body as TillJson;
    expect(updated).toMatchObject({ printerHost: null, printerPort: 9101, status: 'INACTIVE' });
    const code = (await admin.pairingCode(till.id).expect(200)).body as {
      code: string;
      expiresAt: string;
    };
    expect(code.code).toMatch(/^[0-9]{6}$/);
    expect(Date.parse(code.expiresAt)).toBeGreaterThan(Date.now());
    expect((await admin.tills({ edgeNodeId: node.id })).map((row) => row.code)).toEqual(['К3']);
  });

  it('sets six-digit PINs, never reads them back, and locks after wrong tries', async () => {
    const admin = posApi(app, actors.admin);
    const cashier = await seedUser(app, { roles: ['POS_CASHIER'] });
    await admin.setPin(cashier.id, '12345').expect(422);
    await admin.setPin(cashier.id, 'abcdef').expect(422);
    const set = (await admin.setPin(cashier.id, '123456').expect(200)).body as Record<
      string,
      unknown
    >;
    expect(set).toMatchObject({ userId: cashier.id, status: 'ACTIVE', failedCount: 0 });
    expect(JSON.stringify(set)).not.toContain('123456');
    expect(JSON.stringify(await admin.cashiers())).not.toMatch(/pinHash|123456/);
    const disabled = await seedUser(app, { roles: ['POS_CASHIER'], status: 'DISABLED' });
    await admin.setPin(disabled.id, '123456').expect(403);
    const inactive = (await admin.setCashierStatus(cashier.id, 'INACTIVE').expect(200))
      .body as Record<string, unknown>;
    expect(inactive.status).toBe('INACTIVE');
    await admin.unlock(cashier.id).expect(200);
    await posApi(app, actors.office).setPin(cashier.id, '123456').expect(403);
    expect(
      (await posApi(app, actors.office).cashiers()).some((row) => row.userId === cashier.id),
    ).toBe(true);
  });

  it('lets a cashier change their own PIN through the edge, old PIN first (ADR-0360)', async () => {
    const admin = posApi(app, actors.admin);
    const node = (await admin.createNode({ code: 'PINE', name: 'ПИН' }).expect(201))
      .body as EdgeNodeJson;
    const { token } = await admin.issueToken(node.id);
    const cashier = await seedUser(app, { roles: ['POS_CASHIER'] });
    await admin.setPin(cashier.id, '123456').expect(200);
    const change = (oldPin: string, newPin: string) =>
      admin.changeCashierPin(token, { userId: cashier.id, oldPin, newPin, tillCode: 'К1' });

    // Only an edge's token.
    await admin
      .http()
      .post('/api/v1/pos/sync/cashier-pin')
      .set(admin.auth)
      .send({ userId: cashier.id, oldPin: '123456', newPin: '482915', tillCode: 'К1' })
      .expect(401);
    // A weak new PIN is refused before the old one is looked at.
    expect((await change('123456', '111111').expect(422)).body).toMatchObject({
      code: 'POS_PIN_WEAK',
    });
    await change('123456', '123456').expect(422);
    await change('123456', '234567').expect(422);
    // A wrong old PIN counts towards the lock.
    expect((await change('000001', '482915').expect(401)).body).toMatchObject({
      code: 'POS_PIN_INVALID',
      params: { attemptsLeft: 4 },
    });

    const done = (await change('123456', '482915').expect(200)).body as { pinSetAt: string };
    expect(Number.isNaN(Date.parse(done.pinSetAt))).toBe(false);
    expect(JSON.stringify(done)).not.toContain('482915');
    const row = (await admin.cashiers()).find((entry) => entry.userId === cashier.id);
    expect(row).toMatchObject({ failedCount: 0 });
    // The old PIN no longer works; the new one does.
    await change('123456', '715329').expect(401);
    await change('482915', '715329').expect(200);

    // Five wrong tries lock it for a minute; the admin's unlock and reset still work.
    for (let i = 0; i < 4; i += 1) await change('000002', '482915').expect(401);
    expect((await change('000002', '482915').expect(423)).body).toMatchObject({
      code: 'POS_CASHIER_LOCKED',
    });
    await change('715329', '482915').expect(423);
    await admin.unlock(cashier.id).expect(200);
    await admin.setPin(cashier.id, '135790').expect(200);
    await change('135790', '482915').expect(200);
    await admin.setCashierStatus(cashier.id, 'INACTIVE').expect(200);
    await change('482915', '715329').expect(409);
  });

  it('sets the tills a cashier works: managers only, audited once per change, kept by a PIN reset', async () => {
    const admin = posApi(app, actors.admin);
    const office = posApi(app, actors.office);
    const node = (await admin.createNode({ code: 'CTL1', name: 'Кассчны касс' }).expect(201))
      .body as EdgeNodeJson;
    const till = async (code: string) =>
      (
        (
          await admin
            .createTill({
              edgeNodeId: node.id,
              warehouseId: storeId,
              code,
              name: code,
              printerHost: null,
            })
            .expect(201)
        ).body as TillJson
      ).id;
    const [first, second] = [await till('КТ1'), await till('КТ2')];
    const cashier = await seedUser(app, { roles: ['POS_CASHIER'] });
    await admin.setPin(cashier.id, '246810').expect(200);
    const tillsOf = async () =>
      (await admin.cashiers()).find((row) => row.userId === cashier.id)?.tillIds;
    const auditRows = async () => {
      const db = await connectAs('admin');
      try {
        return (
          await db.query<{ before: unknown; after: unknown }>(
            `SELECT before, after FROM audit_log
              WHERE entity = 'pos_cashiers' AND action = 'UPDATE' AND entity_id = $1
              ORDER BY id`,
            [String(cashier.id)],
          )
        ).rows;
      } finally {
        await db.end();
      }
    };

    // Only a manager sets them; the office's try changes nothing.
    await admin.setCashierTills(cashier.id, [first]).expect(200);
    await office.setCashierTills(cashier.id, [first, second]).expect(403);
    expect(await tillsOf()).toEqual([first]);

    // An unknown cashier.
    await admin.setCashierTills(999_999_999, [first]).expect(404);

    // A change writes one audit row with the lists before and after; the same list again writes none.
    const before = (await auditRows()).length;
    const saved = (await admin.setCashierTills(cashier.id, [second, first]).expect(200)).body as {
      tillIds: number[];
    };
    expect(saved.tillIds).toEqual([first, second]);
    const rows = await auditRows();
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toEqual({
      before: { tillIds: [first] },
      after: { tillIds: [first, second] },
    });
    await admin.setCashierTills(cashier.id, [first, second]).expect(200);
    expect(await auditRows()).toHaveLength(before + 1);

    // A new PIN without a list leaves the list as it is.
    await admin.setPin(cashier.id, '135790').expect(200);
    expect(await tillsOf()).toEqual([first, second]);
  });

  it('keeps a till’s own settings over the store’s: saved, checked, cleared with null, audited', async () => {
    const admin = posApi(app, actors.admin);
    const finance = financeApi(app, actors.admin);
    const node = (await admin.createNode({ code: 'OWN1', name: 'Өөрийн тохиргоо' }).expect(201))
      .body as EdgeNodeJson;
    const box = await finance.cashBox('POS-OWN1');
    const closed = await finance.cashBox('POS-OWN2');
    await finance.patchMoneyAccount(closed.id, { status: 'INACTIVE' }).expect(200);

    // Given at creation, kept; a new till inherits everything else.
    const till = (
      await admin
        .createTill({
          edgeNodeId: node.id,
          warehouseId: storeId,
          code: 'Ө1',
          name: 'Өөрийн касс',
          printerHost: null,
          returnWindowDays: 3,
          receiptTitle: '  Касс Ө1  ',
        })
        .expect(201)
    ).body as TillJson;
    expect(till).toMatchObject({
      returnWindowDays: 3,
      receiptTitle: 'Касс Ө1',
      handoverMoneyAccountId: null,
      supervisorRequired: null,
      receiptFooter: null,
      ebarimtDistrictCode: null,
      ebarimtClassificationCode: null,
      paymentTypeIds: [],
    });

    // Every override at once.
    const saved = (
      await admin
        .updateTill(till.id, {
          handoverMoneyAccountId: box.id,
          supervisorRequired: false,
          receiptFooter: 'Баярлалаа',
          ebarimtDistrictCode: '0412',
          ebarimtClassificationCode: '1234567',
        })
        .expect(200)
    ).body as TillJson;
    expect(saved).toMatchObject({
      handoverMoneyAccountId: box.id,
      returnWindowDays: 3,
      supervisorRequired: false,
      receiptTitle: 'Касс Ө1',
      receiptFooter: 'Баярлалаа',
      ebarimtDistrictCode: '0412',
      ebarimtClassificationCode: '1234567',
    });
    expect(await admin.till(till.id)).toMatchObject({ handoverMoneyAccountId: box.id });

    // Checked: a closed box, an unknown box, codes of the wrong shape, a window past the limit.
    await admin.updateTill(till.id, { handoverMoneyAccountId: closed.id }).expect(422);
    await admin.updateTill(till.id, { handoverMoneyAccountId: 999_999_999 }).expect(404);
    await admin.updateTill(till.id, { ebarimtDistrictCode: '41' }).expect(422);
    await admin.updateTill(till.id, { ebarimtClassificationCode: '12345' }).expect(422);
    await admin.updateTill(till.id, { returnWindowDays: 400 }).expect(422);
    await admin.updateTill(till.id, { returnWindowDays: -1 }).expect(422);
    await admin.updateTill(till.id, { receiptTitle: 'x'.repeat(201) }).expect(422);
    expect(await admin.till(till.id)).toMatchObject({
      handoverMoneyAccountId: box.id,
      returnWindowDays: 3,
      ebarimtDistrictCode: '0412',
    });

    // Null (or a blank text) returns to the store's value; an absent key keeps the till's.
    const cleared = (
      await admin
        .updateTill(till.id, {
          handoverMoneyAccountId: null,
          returnWindowDays: null,
          receiptTitle: '   ',
          ebarimtDistrictCode: null,
        })
        .expect(200)
    ).body as TillJson;
    expect(cleared).toMatchObject({
      handoverMoneyAccountId: null,
      returnWindowDays: null,
      receiptTitle: null,
      ebarimtDistrictCode: null,
      supervisorRequired: false,
      receiptFooter: 'Баярлалаа',
      ebarimtClassificationCode: '1234567',
    });

    // The office reads and does not change.
    await posApi(app, actors.office).updateTill(till.id, { returnWindowDays: 1 }).expect(403);
    expect((await posApi(app, actors.office).till(till.id)).returnWindowDays).toBeNull();

    // The audit has the values before and after.
    const db = await connectAs('admin');
    try {
      const rows = (
        await db.query<{ before: Record<string, unknown>; after: Record<string, unknown> }>(
          `SELECT before, after FROM audit_log
            WHERE entity = 'pos_tills' AND action = 'UPDATE' AND entity_id = $1 ORDER BY id`,
          [String(till.id)],
        )
      ).rows;
      expect(rows.at(-1)?.before).toMatchObject({
        returnWindowDays: 3,
        receiptTitle: 'Касс Ө1',
        handoverMoneyAccountId: box.id,
      });
      expect(rows.at(-1)?.after).toEqual({
        handoverMoneyAccountId: null,
        returnWindowDays: null,
        receiptTitle: null,
        ebarimtDistrictCode: null,
      });
    } finally {
      await db.end();
    }
  });

  it('lets a till offer some of the store’s payment types, always with cash', async () => {
    const admin = posApi(app, actors.admin);
    const node = (await admin.createNode({ code: 'OWN2', name: 'Төлбөрийн хэлбэр' }).expect(201))
      .body as EdgeNodeJson;
    const till = (
      await admin
        .createTill({
          edgeNodeId: node.id,
          warehouseId: storeId,
          code: 'Ө2',
          name: 'Бэлэн ба карт',
          printerHost: null,
        })
        .expect(201)
    ).body as TillJson;
    const types = (await admin.http().get('/api/v1/pos/payment-types').set(admin.auth).expect(200))
      .body as { id: number; kind: string; status: string }[];
    const active = types.filter((type) => type.status === 'ACTIVE');
    const cash = active.find((type) => type.kind === 'CASH');
    const card = active.find((type) => type.kind === 'CARD');
    if (!cash || !card) throw new Error('the seeded cash and card types are missing');

    // Without cash, an unknown type, or by the office: refused, nothing changes.
    await admin.setTillPaymentTypes(till.id, [card.id]).expect(422);
    await admin.setTillPaymentTypes(till.id, [cash.id, 999_999_999]).expect(422);
    await posApi(app, actors.office).setTillPaymentTypes(till.id, [cash.id]).expect(403);
    expect((await admin.till(till.id)).paymentTypeIds).toEqual([]);

    // In the store's order, whatever order they were sent in, each once.
    const saved = (
      await admin.setTillPaymentTypes(till.id, [card.id, cash.id, card.id]).expect(200)
    ).body as TillJson;
    const order = active.map((type) => type.id).filter((id) => id === cash.id || id === card.id);
    expect(saved.paymentTypeIds).toEqual(order);
    expect((await admin.tills({ edgeNodeId: node.id }))[0]?.paymentTypeIds).toEqual(order);

    // An empty list offers every type again.
    expect(
      ((await admin.setTillPaymentTypes(till.id, []).expect(200)).body as TillJson).paymentTypeIds,
    ).toEqual([]);
  });
});
