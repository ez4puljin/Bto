import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type {
  EdgePrintableReceipt,
  EdgePairResponse,
  EdgeLoginResponse,
  EdgeReturnSale,
} from '@tugeel/shared/pos';
import { SyncRunner } from '../../src/edge/services/sync.runner';
import { createEdgeApp, edgeDatabase, kioskApi } from '../harness/edge';
import { FakePosapi } from '../harness/fake-posapi';
import { unitOf } from '../harness/catalog';
import { businessDate } from '@tugeel/shared/time';
import request from 'supertest';
import { createHttpApp } from '../harness/apps';
import { setSetting } from '../harness/finance';
import { bearer } from '../harness/identity';
import { expectReconciled } from '../harness/inventory';
import { posActors, posStore } from '../harness/pos';

it('carries city tax through the till, printed data, PosAPI and the centre on a partial return', async () => {
  const posapi = new FakePosapi();
  const central = await createHttpApp();
  let edge: NestExpressApplication | undefined;
  try {
    await posapi.start();
    await central.listen(0, '127.0.0.1');
    const port = (central.getHttpServer().address() as AddressInfo).port;
    const { admin, accountant } = await posActors(central);
    const store = await posStore(central, admin, 'CX', true);
    await store.pos
      .setSettings({ ebarimtDistrictCode: '1234', ebarimtClassificationCode: '1234567' })
      .expect(200);
    const product = await store.product('9292', 'Cola', '1000', '10');
    await request(central.getHttpServer())
      .patch('/api/v1/products/' + product.id + '/ebarimt')
      .set(bearer(accountant))
      .send({ cityTax: true })
      .expect(200);
    await setSetting(central, admin, 'tax.city_tax_rate_pct', '2', businessDate());
    edge = await createEdgeApp({
      databaseUrl: await edgeDatabase(),
      centralUrl: 'http://127.0.0.1:' + port,
      nodeToken: store.edgeToken,
      ebarimt: { posapiUrl: posapi.url, lookupUrl: posapi.url, timeoutMs: 1500 },
    });
    const kiosk = kioskApi(edge);
    const sync = edge.get(SyncRunner);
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
    await kiosk.post('/shifts/open', { openingFloat: '10000' }).expect(200);
    const sale = (
      await kiosk
        .post('/sales', {
          clientId: randomUUID(),
          lines: [{ productUnitId: unitOf(product, 'PCS').id, qty: '2' }],
          tenders: [{ kind: 'CASH', amount: '2600' }],
        })
        .expect(200)
    ).body as EdgePrintableReceipt;
    expect(sale.receipt).toMatchObject({ cityTaxTotal: '46.43', vatTotal: '232.14' });
    expect(posapi.receiptPosts().at(-1)).toMatchObject({ totalCityTax: 46.43, totalVAT: 232.14 });
    const found = (
      await kiosk.get('/returns/sale?number=' + encodeURIComponent(sale.receipt.number)).expect(200)
    ).body as EdgeReturnSale;
    const refund = (
      await kiosk
        .post('/returns', {
          clientId: randomUUID(),
          refundsSaleClientId: found.clientId,
          lines: [{ refundsLineNo: 1, qty: '1', damaged: false }],
          approval: { supervisorUserId: store.supervisorId, pin: '654321' },
        })
        .expect(200)
    ).body as EdgePrintableReceipt;
    expect(refund.receipt).toMatchObject({ cityTaxTotal: '23.21', vatTotal: '116.07' });
    expect(posapi.receiptPosts().at(-1)).toMatchObject({
      inactiveId: sale.receipt.ebarimt.ddtd,
      totalAmount: 1300,
      // 1300 × 2 / 112: the kept part taxed anew, not 46.43 − 23.21 (2026-12-29).
      totalCityTax: 23.21,
      totalVAT: 116.07,
      reportMonth: null,
    });
    await sync.pushOnce();
    const list = await store.pos.sales({ tillId: store.till.id });
    expect(list.data.map((row) => row.number)).toEqual(
      expect.arrayContaining([sale.receipt.number, refund.receipt.number]),
    );
    await expectReconciled(central);
  } finally {
    await edge?.close();
    await posapi.stop();
    await central.close();
  }
});
