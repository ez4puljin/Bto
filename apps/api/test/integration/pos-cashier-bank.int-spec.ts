import type { NestExpressApplication } from '@nestjs/platform-express';
import { XLSX_CONTENT_TYPE } from '@tugeel/shared/files';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { cashierDay } from '../../src/modules/finance/services/bank-statements.service';
import { createHttpApp } from '../harness/apps';
import { idempotency, type ProductJson } from '../harness/catalog';
import { financeApi } from '../harness/finance';
import { bearer } from '../harness/identity';
import { expectReconciled } from '../harness/inventory';
import { posActors, posApi, posStore, saleDoc, saleEvent } from '../harness/pos';

interface Amounts {
  CASH: string | null;
  TRANSFER: string | null;
  CARD: string | null;
  CREDIT: string | null;
}
interface HandinViewJson {
  days: {
    tillId: number;
    day: string;
    handedIn: Amounts;
    tillHandedIn: Amounts;
    difference: Amounts;
    cashiers: {
      cashierUserId: number;
      sold: Amounts;
      handedIn: Amounts;
      typed: Record<string, string | null>;
      statementTransfer: { amount: string; lineCount: number } | null;
    }[];
  }[];
}

const HEADER = [
  'Гүйлгээний огноо',
  'Салбар',
  'Эхний үлдэгдэл',
  'Дебит гүйлгээ',
  'Кредит гүйлгээ',
  'Эцсийн үлдэгдэл',
  'Гүйлгээний утга',
  'Харьцсан данс',
];

/** A statement laid out like Khan Bank's; every number and name is made up. */
async function statementFile(rows: readonly (readonly unknown[])[]): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Sheet1');
  sheet.addRow(['Хэвлэсэн огноо:', '', '', '', '', 'Интервал:', '']);
  sheet.addRow(HEADER);
  rows.forEach((row) => sheet.addRow([...row]));
  sheet.addRow(['Нийт дүн:']);
  return Buffer.from(await book.xlsx.writeBuffer());
}

/**
 * ADR-0348 (owner 2026-12-12): each cashier's sender account set for the company bank account; the
 * statement's money in from it fills that cashier's transfer hand-in of the day and wins over the
 * amount the floor organiser typed before the statement came. Synthetic data only.
 */
describe('pos hand-ins: transfers from the cashiers’ own accounts (ADR-0348)', () => {
  let app: NestExpressApplication;
  let actors: Awaited<ReturnType<typeof posActors>>;
  let store: Awaited<ReturnType<typeof posStore>>;
  let cola: ProductJson;
  let bankId: number;
  const NUMBER = '5000000071';
  const SENDER = '5890546593';
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createHttpApp();
    actors = await posActors(app);
    store = await posStore(app, actors.admin, 'HB');
    cola = await store.product('9531', 'Кола', '1000', '20');
    const gl = (
      await financeApi(app, actors.admin)
        .createAccount({ code: '110971', name: 'Кассын шилжүүлэг', journal: 'BANK' })
        .expect(201)
    ).body as { id: number };
    const money = (await http().get('/api/v1/money-accounts').set(bearer(actors.admin)).expect(200))
      .body as { id: number; glAccountId: number }[];
    const made = money.find((row) => row.glAccountId === gl.id);
    const saved = made
      ? await http()
          .put(`/api/v1/money-accounts/${made.id}`)
          .set(bearer(actors.admin))
          .send({ bankAccountNo: NUMBER })
          .expect(200)
      : await http()
          .post('/api/v1/money-accounts')
          .set(bearer(actors.admin))
          .send({
            code: 'HB-BANK',
            name: 'Кассын шилжүүлгийн данс',
            kind: 'BANK',
            branchId: null,
            bankName: 'Туршилт',
            bankAccountNo: NUMBER,
            glAccountId: gl.id,
          })
          .expect(201);
    bankId = (saved.body as { id: number }).id;
  });
  afterAll(async () => {
    await expectReconciled(app);
    await app.close();
  });

  it('counts the night after midnight as the day before', () => {
    // 2026-12-11 01:30 in Ulaanbaatar (UTC+8) is the cashier's 2026-12-10.
    expect(cashierDay(new Date('2026-12-10T17:30:00Z'))).toBe('2026-12-10');
    // 2026-12-11 06:30 in Ulaanbaatar is already the 11th.
    expect(cashierDay(new Date('2026-12-10T22:30:00Z'))).toBe('2026-12-11');
    expect(cashierDay(new Date('2026-12-10T14:06:00Z'))).toBe('2026-12-10');
  });

  it('fills the cashier’s transfer from the statement, over the typed amount', async () => {
    const { clientId } = await store.openShift('0');
    const sell = (cashierUserId: number, amount: string) =>
      saleDoc(
        [{ product: cola, qty: '1' }],
        {
          tillCode: store.till.code,
          shiftClientId: clientId,
          cashierUserId,
          number: store.nextNumber(),
          tenders: [{ kind: 'TRANSFER', amount }],
        },
        store.retailPrice,
      );
    const price = store.retailPrice(cola);
    const applied = await store.replay([
      saleEvent(sell(store.cashierId, `${price}.00`)),
      saleEvent(sell(store.supervisorId, `${price}.00`)),
    ]);
    expect(applied.map((row) => row.status)).toEqual(['APPLIED', 'APPLIED']);

    const accountant = posApi(app, actors.accountant);
    const view = async () =>
      (
        await accountant
          .http()
          .get('/api/v1/pos/handins')
          .query({ from: store.today, to: store.today, tillId: store.till.id })
          .set(accountant.auth)
          .expect(200)
      ).body as HandinViewJson;
    const cashierOf = (body: HandinViewJson, userId: number) =>
      body.days[0]?.cashiers.find((row) => row.cashierUserId === userId);

    // The cashier's sender account, set for the company account (an account number once).
    const put = (rows: object[], token = actors.accountant) =>
      http()
        .put('/api/v1/finance/bank-statements/cashier-accounts')
        .set(bearer(token))
        .send({ moneyAccountId: bankId, rows });
    await put([
      { cashierUserId: store.cashierId, senderAccount: '58905-46593' },
      { cashierUserId: store.supervisorId, senderAccount: SENDER },
    ]).expect(422);
    await put([{ cashierUserId: store.cashierId, senderAccount: SENDER }], actors.office).expect(
      403,
    );
    const saved = await put([{ cashierUserId: store.cashierId, senderAccount: '5890 546593' }]);
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual([{ cashierUserId: store.cashierId, senderAccount: SENDER }]);
    const read = await http()
      .get('/api/v1/finance/bank-statements/cashier-accounts')
      .query({ moneyAccountId: bankId })
      .set(bearer(actors.accountant))
      .expect(200);
    expect(read.body).toEqual(saved.body);

    // Before the statement the floor organiser types 1000 for the cashier: the difference follows it.
    await accountant
      .http()
      .put('/api/v1/pos/handins/amount')
      .set(accountant.auth)
      .send({
        tillId: store.till.id,
        day: store.today,
        kind: 'TRANSFER',
        amount: '1000',
        cashierUserId: store.cashierId,
      })
      .expect(204);
    let mine = cashierOf(await view(), store.cashierId);
    expect(mine?.handedIn.TRANSFER).toBe('1000.00');
    expect(mine?.statementTransfer).toBeNull();

    // The statement: the cashier's money in (two transfers, summed), another sender's, a debit.
    const stamp = store.today.replaceAll('-', '/');
    const bytes = await statementFile([
      [`${stamp} 21:05`, '5', 0, 0, Number(price) - 300, 0, 'БАТЦЭЦЭГ-с', Number(SENDER)],
      [`${stamp} 22:06`, '5', 0, 0, 300, 0, 'БАТЦЭЦЭГ-с', Number(SENDER)],
      [`${stamp} 22:10`, '5', 0, 0, 999, 0, 'Өөр хүн', 5000000072],
    ]);
    const issued = (
      await http()
        .post('/api/v1/files/presign')
        .set(bearer(actors.accountant))
        .send({
          kind: 'finance.bank_statement',
          contentType: XLSX_CONTENT_TYPE,
          sizeBytes: bytes.length,
        })
        .expect(201)
    ).body as { fileId: number; uploadUrl: string };
    await http()
      .put(issued.uploadUrl)
      .set('Content-Type', XLSX_CONTENT_TYPE)
      .send(bytes)
      .expect(204);
    const uploaded = await http()
      .post('/api/v1/finance/bank-statements')
      .set(bearer(actors.accountant))
      .set(idempotency())
      .send({ fileId: issued.fileId, fileName: `Statement_MNT_${NUMBER} (1).xlsx` })
      .expect(201);
    const statementId = (uploaded.body as { statement: { id: number } }).statement.id;
    const detail = (
      await http()
        .get(`/api/v1/finance/bank-statements/${statementId}`)
        .set(bearer(actors.accountant))
        .expect(200)
    ).body as { lines: { posTillId: number | null; posCashierUserId: number | null }[] };
    expect(detail.lines.map((line) => line.posCashierUserId)).toEqual([
      store.cashierId,
      store.cashierId,
      null,
    ]);

    const after = await view();
    mine = cashierOf(after, store.cashierId);
    expect(mine?.statementTransfer).toEqual({ amount: `${price}.00`, lineCount: 2 });
    expect(mine?.typed.TRANSFER).toBe('1000.00');
    expect(mine?.handedIn.TRANSFER).toBe(`${price}.00`);
    // The supervisor's own transfer is still to come.
    expect(cashierOf(after, store.supervisorId)?.handedIn.TRANSFER).toBeNull();
    expect(after.days[0]?.tillHandedIn.TRANSFER).toBeNull();

    // A line marked with the till by hand is the till's, no longer the cashier's.
    const lines = (
      await http()
        .get(`/api/v1/finance/bank-statements/${statementId}`)
        .set(bearer(actors.accountant))
        .expect(200)
    ).body as { lines: { id: number }[] };
    await http()
      .patch(`/api/v1/finance/bank-statements/${statementId}/lines/${lines.lines[1]?.id ?? 0}`)
      .set(bearer(actors.accountant))
      .send({ posTillId: store.till.id })
      .expect(200);
    mine = cashierOf(await view(), store.cashierId);
    expect(mine?.statementTransfer).toEqual({ amount: `${Number(price) - 300}.00`, lineCount: 1 });
  });
});
