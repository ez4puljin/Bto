import { businessDate } from '@tugeel/shared/time';
import request from 'supertest';
import { createHttpApp } from '../harness/apps';
import { financeApi, setSetting } from '../harness/finance';
import { bearer } from '../harness/identity';
import { expectReconciled } from '../harness/inventory';
import { posActors, posStore, saleDoc, saleEvent, shiftCloseEvent } from '../harness/pos';

it('checks both taxes, refunds at the original rate and books the remainder once at close', async () => {
  const app = await createHttpApp();
  try {
    const { admin, accountant } = await posActors(app);
    const store = await posStore(app, admin, 'CT', true);
    const product = await store.product('9291', 'Cola', '1000', '20');
    const tax = async (cityTax: boolean) =>
      request(app.getHttpServer())
        .patch('/api/v1/products/' + product.id + '/ebarimt')
        .set(bearer(accountant))
        .send({ cityTax })
        .expect(200);
    await tax(true);
    await setSetting(app, admin, 'tax.city_tax_rate_pct', '2', businessDate());
    const { clientId: shiftClientId, shift } = await store.openShift('0');
    const make = (original?: string) => {
      const doc = saleDoc(
        [
          {
            product,
            qty: original ? '1' : '2',
            unitPrice: '1120',
            refundsLineNo: original ? 1 : undefined,
          },
        ],
        {
          tillCode: store.till.code,
          shiftClientId,
          cashierUserId: store.cashierId,
          number: store.nextNumber(),
          kind: original ? 'RETURN' : 'SALE',
          ...(original
            ? { approvedByUserId: store.supervisorId, refundsSaleClientId: original }
            : {}),
          tenders: [{ kind: 'CASH', amount: original ? '1120.00' : '2240.00' }],
        },
        store.retailPrice,
      );
      doc.vatTotal = original ? '100.00' : '200.00';
      Object.assign((doc.lines as object[])[0]!, {
        vatAmount: doc.vatTotal,
        cityTaxAmount: original ? '20.00' : '40.00',
        cityTaxRatePct: '2.00',
      });
      return doc;
    };
    const bad = make();
    Object.assign((bad.lines as object[])[0]!, { cityTaxAmount: '39.99' });
    expect((await store.replay([saleEvent(bad)]))[0]?.code).toBe('POS_TOTALS_MISMATCH');
    const sale = make();
    expect((await store.replay([saleEvent(sale)]))[0]).toMatchObject({ status: 'APPLIED' });
    await tax(false);
    const refund = make(sale.clientId as string);
    expect((await store.replay([saleEvent(refund)]))[0]).toMatchObject({ status: 'APPLIED' });
    expect(
      (
        await store.replay([
          shiftCloseEvent({ shiftClientId, countedCash: '1120', floatKept: '0' }),
        ])
      )[0],
    ).toMatchObject({ status: 'APPLIED' });
    const closed = await store.pos.shift(shift.id);
    const entry = await financeApi(app, accountant).journalGet(closed.journalEntryId ?? 0);
    expect(
      Object.fromEntries(
        (entry.lines ?? []).map((line) => [line.accountCode, [line.debit, line.credit]]),
      ),
    ).toEqual({
      '100102': ['1120.00', '0.00'],
      '510102': ['0.00', '2000.00'],
      '520101': ['1000.00', '0.00'],
      '311004': ['0.00', '100.00'],
      '311005': ['0.00', '20.00'],
    });
    await expectReconciled(app);
  } finally {
    await app.close();
  }
});
