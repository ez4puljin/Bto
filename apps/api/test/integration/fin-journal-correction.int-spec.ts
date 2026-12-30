import type { NestExpressApplication } from '@nestjs/platform-express';
import { addDays, businessDate } from '@tugeel/shared/time';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { inTransaction } from '../../src/common/db/transaction';
import { userRoles } from '../../src/modules/identity/schema';
import { mirrorCompanyRoles } from '../../src/modules/identity/services/company-roles';
import { createHttpApp } from '../harness/apps';
import { idempotency } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';

interface AccountJson {
  id: number;
  code: string;
  balance: string;
}
interface LinkJson {
  id: number;
  number: string;
  reason: string;
}
interface EntryJson {
  id: number;
  number: string;
  entryDate: string;
  reversesId: number | null;
  reversedById: number | null;
  correctable: string;
  corrects: LinkJson | null;
  history: LinkJson[];
  correctedBy: LinkJson | null;
  lines: { accountId: number; debit: string; credit: string; customerId: number | null }[];
}

/**
 * «Гүйлгээ засах» (ADR-0323): a posted manual entry is reversed on its own date and written again
 * in one step, the three entries tied together; what is refused leaves the books untouched; the
 * right is its own and does not need the journal's. Synthetic data.
 */
describe('finance journal correction', () => {
  let app: NestExpressApplication;
  let admin: string;
  let office: string;
  let corrector: string;
  let debt: AccountJson;
  let other: AccountJson;
  let first: number;
  let second: number;
  const today = businessDate();
  const http = () => request(app.getHttpServer());
  const entryOf = async (id: number) =>
    (await http().get(`/api/v1/journal-entries/${id}`).set(bearer(admin)).expect(200))
      .body as EntryJson;
  const balanceOf = async (id: number) => {
    const all = (await http().get('/api/v1/gl-accounts').set(bearer(admin)).expect(200))
      .body as AccountJson[];
    return Number(all.find((row) => row.id === id)?.balance);
  };
  const customer = async (code: string) =>
    (
      (
        await http()
          .post('/api/v1/customers')
          .set(bearer(admin))
          .set(idempotency())
          .send({
            kind: 'COMPANY',
            code,
            name: `Засварын харилцагч ${code}`,
            settlementGroup: 'MONTH_END',
          })
          .expect(201)
      ).body as { id: number }
    ).id;
  const post = async (customerId: number, amount: string) =>
    (
      await http()
        .post('/api/v1/journal-entries/by-account')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          journal: 'RECEIVABLE_PAYABLE',
          entryDate: today,
          description: 'Буруу бичсэн авлага',
          accountId: debt.id,
          counterAccountId: other.id,
          side: 'DEBIT',
          amount,
          party: { customerId },
        })
        .expect(201)
    ).body as EntryJson;
  const corrected = (customerId: number, amount: string, reason = 'Дүн, харилцагч буруу') => ({
    reason,
    entryDate: today,
    description: 'Зөв бичсэн авлага',
    lines: [
      { accountId: debt.id, debit: amount, customerId },
      { accountId: other.id, credit: amount },
    ],
  });
  const correct = (id: number, body: object, token = admin) =>
    http()
      .post(`/api/v1/journal-entries/${id}/correct`)
      .set(bearer(token))
      .set(idempotency())
      .send(body);

  beforeAll(async () => {
    app = await createHttpApp();
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    office = (await login(app, await seedUser(app, { roles: ['OFFICE'] }))).accessToken;
    // A position's role with the correction right and reading, without the journal's own right.
    const role = await http()
      .post('/api/v1/roles')
      .set(bearer(admin))
      .send({ name: 'Гүйлгээ засагч', permissions: ['finance.read', 'finance.journal.correct'] })
      .expect(201);
    const holder = await seedUser(app);
    const db = app.get<Db>(DB);
    await db
      .insert(userRoles)
      .values({ userId: holder.id, roleId: (role.body as { id: number }).id });
    await inTransaction(db, (tx) => mirrorCompanyRoles(tx, holder.id));
    corrector = (await login(app, holder)).accessToken;

    debt = (
      await http()
        .post('/api/v1/gl-accounts')
        .set(bearer(admin))
        .send({ code: '122778', name: 'Засварын авлага', journal: 'RECEIVABLE_PAYABLE' })
        .expect(201)
    ).body as AccountJson;
    const all = (await http().get('/api/v1/gl-accounts').set(bearer(admin)).expect(200))
      .body as AccountJson[];
    const found = all.find((row) => row.code === '730101');
    if (!found) throw new Error('the seeded expense account is missing');
    other = found;
    first = await customer('0781');
    second = await customer('0782');
  });
  afterAll(async () => {
    await app.close();
  });

  it('reverses the entry on its own date and writes the corrected one, tied together', async () => {
    const original = await post(first, '5000');
    expect((await entryOf(original.id)).correctable).toBe('YES');
    expect(await balanceOf(debt.id)).toBe(5000);

    const done = await correct(original.id, corrected(second, '7000')).expect(200);
    const entry = done.body as EntryJson;
    expect(entry.id).not.toBe(original.id);
    // ADR-0333: it is the same transaction on screen, its first version in the history.
    expect(entry.number).toBe(original.number);
    expect(entry.history).toEqual([expect.objectContaining({ id: original.id })]);
    expect(entry.corrects).toMatchObject({ id: original.id, number: original.number });
    expect(entry.corrects?.reason).toBe('Дүн, харилцагч буруу');
    expect(entry.correctable).toBe('YES');
    const line = entry.lines.find((row) => row.accountId === debt.id);
    expect(Number(line?.debit)).toBe(7000);
    expect(line?.customerId).toBe(second);

    const before = await entryOf(original.id);
    expect(before.correctable).toBe('REVERSED');
    expect(before.correctedBy).toMatchObject({ id: entry.id, number: entry.number });
    expect(before.reversedById).toEqual(expect.any(Number));
    const reversal = await entryOf(before.reversedById ?? 0);
    expect(reversal.reversesId).toBe(original.id);
    expect(reversal.entryDate).toBe(original.entryDate);
    expect(reversal.correctable).toBe('REVERSAL');
    // 5000 − 5000 + 7000: only the corrected amount is left on the account.
    expect(await balanceOf(debt.id)).toBe(7000);

    // An entry is corrected once; the corrected one is corrected next.
    const again = await correct(original.id, corrected(second, '8000')).expect(409);
    expect(again.body).toMatchObject({
      code: 'JOURNAL_NOT_CORRECTABLE',
      params: { state: 'REVERSED' },
    });
    const reversed = await correct(reversal.id, corrected(second, '8000')).expect(409);
    expect(reversed.body).toMatchObject({ params: { state: 'REVERSAL' } });
    const twice = (await correct(entry.id, corrected(first, '6000', 'Дахин засав')).expect(200))
      .body as EntryJson;
    expect(await balanceOf(debt.id)).toBe(6000);
    expect(twice.number).toBe(original.number);
    expect(twice.history.map((row) => row.id)).toEqual([entry.id, original.id]);
  });

  it('writes nothing when the corrected entry is refused', async () => {
    const original = await post(first, '1000');
    const balance = await balanceOf(debt.id);
    // Unbalanced; a future date; no reason.
    await correct(original.id, {
      ...corrected(first, '2000'),
      lines: [
        { accountId: debt.id, debit: '2000', customerId: first },
        { accountId: other.id, credit: '1500' },
      ],
    }).expect(422);
    await correct(original.id, { ...corrected(first, '2000'), entryDate: '2099-01-01' }).expect(
      422,
    );
    await correct(original.id, { ...corrected(first, '2000'), reason: ' ' }).expect(422);
    const still = await entryOf(original.id);
    expect(still.reversedById).toBeNull();
    expect(still.correctable).toBe('YES');
    expect(await balanceOf(debt.id)).toBe(balance);
  });

  it('asks its own right, and that right is enough without the journal’s', async () => {
    const original = await post(first, '3000');
    await correct(original.id, corrected(first, '3500'), office).expect(403);
    const done = await correct(original.id, corrected(first, '3500'), corrector).expect(200);
    expect((done.body as EntryJson).corrects?.id).toBe(original.id);
    // The correction right posts no entry of its own.
    await http()
      .post('/api/v1/journal-entries')
      .set(bearer(corrector))
      .set(idempotency())
      .send({ entryDate: today, description: 'Шинэ бичилт', lines: corrected(first, '100').lines })
      .expect(403);
  });
  it('shows a corrected entry as one line, its pair only when asked (ADR-0326)', async () => {
    const original = await post(first, '2500');
    const entry = (await correct(original.id, corrected(first, '2600')).expect(200))
      .body as EntryJson;
    const reversalId = (await entryOf(original.id)).reversedById;
    const lines = async (withCancelled: boolean) =>
      (
        (
          await http()
            .get('/api/v1/finance/reports/ledger/lines')
            .query({ kind: 'PARTY', from: today, to: today, accountId: debt.id, withCancelled })
            .set(bearer(admin))
            .expect(200)
        ).body as { data: { entryId: number }[] }
      ).data.map((row) => row.entryId);
    const hidden = await lines(false);
    expect(hidden).toContain(entry.id);
    expect(hidden).not.toContain(original.id);
    expect(hidden).not.toContain(reversalId);
    const shown = await lines(true);
    expect(shown).toEqual(expect.arrayContaining([original.id, reversalId, entry.id]));

    const listed = async (hideCancelled: boolean) =>
      (
        (
          await http()
            .get('/api/v1/journal-entries')
            .query({
              from: today,
              to: today,
              journal: 'RECEIVABLE_PAYABLE',
              hideCancelled,
              limit: 200,
            })
            .set(bearer(admin))
            .expect(200)
        ).body as { data: { id: number }[] }
      ).data.map((row) => row.id);
    const list = await listed(true);
    expect(list).toContain(entry.id);
    expect(list).not.toContain(original.id);
    expect(list).not.toContain(reversalId);
    expect(await listed(false)).toEqual(expect.arrayContaining([original.id, reversalId]));
  });

  it('leaves another company’s account out of the party report, its balance in the books (ADR-0423)', async () => {
    const listed = (await http().get('/api/v1/gl-accounts').set(bearer(admin)).expect(200))
      .body as AccountJson[];
    const hidden =
      listed.find((row) => row.code === '310104') ??
      ((
        await http()
          .post('/api/v1/gl-accounts')
          .set(bearer(admin))
          .send({
            code: '310104',
            name: 'Компанид өгөх өглөг Хархорин',
            journal: 'RECEIVABLE_PAYABLE',
          })
          .expect(201)
      ).body as AccountJson);
    const supplierId = (
      (
        await http()
          .post('/api/v1/suppliers')
          .set(bearer(admin))
          .set(idempotency())
          .send({ code: '0783', name: 'Хархорины нийлүүлэгч' })
          .expect(201)
      ).body as { id: number }
    ).id;
    await http()
      .post('/api/v1/journal-entries')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        entryDate: today,
        description: 'Хархорины өглөг',
        lines: [
          { accountId: debt.id, debit: '900', customerId: first },
          { accountId: hidden.id, credit: '900', supplierId },
        ],
      })
      .expect(201);

    const report = async (query: object) =>
      (
        await http()
          .get('/api/v1/finance/reports/ledger')
          .query({ kind: 'PARTY', from: today, to: today, ...query })
          .set(bearer(admin))
          .expect(200)
      ).body as { data: { code: string }[] };
    const whole = await report({});
    expect(whole.data.map((row) => row.code)).toContain('122778');
    expect(whole.data.map((row) => row.code)).not.toContain('310104');
    // Picked by its id too: nothing.
    expect((await report({ accountIds: String(hidden.id) })).data).toEqual([]);

    const lines = (
      await http()
        .get('/api/v1/finance/reports/ledger/lines')
        .query({ kind: 'PARTY', from: today, to: today, accountId: debt.id })
        .set(bearer(admin))
        .expect(200)
    ).body as { data: { counters: string[] }[] };
    expect(lines.data.length).toBeGreaterThan(0);
    expect(JSON.stringify(lines.data)).not.toContain('310104');

    const options = await http()
      .get('/api/v1/finance/reports/ledger/accounts')
      .set(bearer(admin))
      .expect(200);
    expect(JSON.stringify(options.body)).not.toContain('310104');
    // The books keep it: the trial balance still has the account.
    const trial = await http()
      .get('/api/v1/finance/reports/trial-balance')
      .query({ from: today, to: today })
      .set(bearer(admin))
      .expect(200);
    // The same supplier has a payable in both companies. The supplier screen can
    // read each account independently, including the opening before the chosen date.
    const own = listed.find((row) => row.code === '310101');
    if (!own) throw new Error('Missing payable');
    await http()
      .post('/api/v1/journal-entries')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        entryDate: today,
        description: 'Supplier payable',
        lines: [
          { accountId: debt.id, debit: '400', customerId: first },
          { accountId: own.id, credit: '400', supplierId },
        ],
      })
      .expect(201);
    const base = '/api/v1/supplier-balances';
    const read = async (path: string, query: object) =>
      (
        await http()
          .get(base + path)
          .query(query)
          .set(bearer(admin))
          .expect(200)
      ).body as { data: unknown[]; balance: string; opening: string };
    for (const [site, amount] of [
      ['muron', '400.00'],
      ['kharkhorin', '900.00'],
    ] as const) {
      expect((await read('/' + supplierId, { site })).balance).toBe(amount);
      const path = '/' + supplierId + '/ledger';
      const linesToday = await read(path, { site, from: today, to: today });
      expect(linesToday.opening).toBe('0.00');
      expect(linesToday.data).toEqual([
        expect.objectContaining({ credit: amount, balanceAfter: amount }),
      ]);
      expect(await read(path, { site, from: addDays(today, 1) })).toMatchObject({
        opening: amount,
        data: [],
      });
    }
    expect((await read('', {})).data).toContainEqual(
      expect.objectContaining({
        supplierId,
        balance: '1300.00',
        muronBalance: '400.00',
        kharkhorinBalance: '900.00',
      }),
    );
    expect((await read('/' + supplierId, {})).balance).toBe('1300.00');
    await http()
      .get(base + '/' + supplierId + '/ledger')
      .set(bearer(admin))
      .query({ site: 'invalid' })
      .expect(422);
    expect(JSON.stringify(trial.body)).toContain('310104');
  });
});
