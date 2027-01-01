import type { INestApplicationContext } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Decimal } from '@tugeel/shared/money';
import type { Client } from 'pg';
import request from 'supertest';
import { ERKHET_FETCH, type ErkhetFetch } from '../../src/integrations/erkhet';
import { ErkhetOpeningFlowService } from '../../src/modules/erkhet/services/erkhet-opening-flow.service';
import { WorkerModule } from '../../src/worker.module';
import { connectAs, createHttpApp } from '../harness/apps';
import { financeApi } from '../harness/finance';
import { bearer, login, seedUser } from '../harness/identity';
import { importsApi } from '../harness/imports';
import { partnersApi } from '../harness/partners';

/** Not a real sign-in: no test reaches Erkhet, the «Erkhet» below is scripted. */
const PASSWORD = 'test-erkhet-password-not-real';
const COMPANY = '1234567890';
const DAY = '2026-12-06';

interface Diff {
  account: string;
  partyCode: string | null;
  erkhet: string;
  bto: string;
  state: string;
}

const tr = (code: string, name: string, cells: string[]): string =>
  `<tr><td>${code}</td><td>${name}</td>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`;
const heading = (code: string): string => tr(code, 'Данс', ['', '', '', '', '', '']);
const closing = (code: string, balance: string): string =>
  balance.startsWith('-')
    ? tr(code, 'Мөр', ['', '', '', '', '', balance.slice(1)])
    : tr(code, 'Мөр', ['', '', '', '', balance, '']);

/**
 * The opening tie-out (ADR-0297, ADR-0435): a party Erkhet settled to zero is not in its report at
 * all and is still corrected, and a document of Bto's own dated before the day is never cancelled.
 */
describe('Erkhet opening tie-out (integration)', () => {
  let app: NestExpressApplication;
  let worker: INestApplicationContext;
  let flow: ErkhetOpeningFlowService;
  let sql: Client;
  let admin: string;
  const http = () => request(app.getHttpServer());

  /** Erkhet's closing balances of the day: accounts, and parties under their account. */
  const erkhet: { accounts: [string, string][]; parties: Record<string, [string, string][]> } = {
    accounts: [],
    parties: {},
  };

  const scriptedErkhet: ErkhetFetch = (url, init) => {
    const headers = init.headers as Record<string, string>;
    const { pathname } = new URL(url);
    const redirect = (location: string, cookie?: string) =>
      new Response(null, {
        status: 302,
        headers: { location, ...(cookie ? { 'set-cookie': cookie } : {}) },
      });
    const html = (rows: string) =>
      Promise.resolve(new Response(`<table><tbody>${rows}</tbody></table>`));
    if (pathname === '/login/' && init.method !== 'POST') {
      return Promise.resolve(
        new Response('<form>', { headers: { 'set-cookie': 'csrftoken=t1; Path=/' } }),
      );
    }
    if (pathname === '/login/') {
      return Promise.resolve(redirect(`/${COMPANY}/`, 'sessionid=s1; Path=/'));
    }
    if (!headers.Cookie?.includes('sessionid=s1')) return Promise.resolve(redirect('/login/'));
    if (pathname === `/${COMPANY}/`) return Promise.resolve(new Response('home'));
    if (pathname.includes('/main-journal/report/generate')) {
      return html(erkhet.accounts.map(([code, balance]) => closing(code, balance)).join(''));
    }
    if (pathname.includes('/debt/report/generate')) {
      return html(
        Object.entries(erkhet.parties)
          .map(
            ([account, parties]) =>
              heading(account) + parties.map(([code, balance]) => closing(code, balance)).join(''),
          )
          .join(''),
      );
    }
    return Promise.resolve(new Response('<html>', { status: 404 }));
  };

  const runOnce = async (correct: boolean): Promise<Diff[]> => {
    const started = await http()
      .post('/api/v1/erkhet/opening/runs')
      .set(bearer(admin))
      .send({ correct })
      .expect(200);
    const { run } = started.body as { run: { id: number } };
    expect(await flow.execute(run.id)).toEqual({ status: 'DONE' });
    const { rows } = await sql.query<{ diffs: Diff[] }>(
      `SELECT summary->'diffs' AS diffs FROM erkhet_opening_runs WHERE id = $1`,
      [run.id],
    );
    return rows[0]?.diffs ?? [];
  };
  /** The books' balance of a party on the day, whatever posted it. */
  const balanceOf = async (account: string, ref: string): Promise<string> => {
    const { rows } = await sql.query<{ balance: string }>(
      `SELECT coalesce(sum(l.debit - l.credit), 0)::text AS balance
         FROM fin.journal_lines l
         JOIN fin.journal_entries e ON e.id = l.entry_id
         JOIN fin.accounts a ON a.id = l.account_id
         JOIN fin.party_refs r ON r.party_id = l.party_id
        WHERE a.code = $1 AND r.external_id = $2 AND e.entry_date <= $3`,
      [account, ref, DAY],
    );
    return new Decimal(rows[0]?.balance ?? '0').toFixed(2);
  };
  const of = (diffs: Diff[], account: string, partyCode: string) =>
    diffs.find((diff) => diff.account === account && diff.partyCode === partyCode);

  let paid: number;
  let owing: number;
  let settled: number;
  let late: number;

  beforeAll(async () => {
    app = await createHttpApp({
      override: (builder) => builder.overrideProvider(ERKHET_FETCH).useValue(scriptedErkhet),
    });
    // The worker's side without its job polling: the test runs each tie-out itself.
    worker = await Test.createTestingModule({ imports: [WorkerModule] })
      .overrideProvider(ERKHET_FETCH)
      .useValue(scriptedErkhet)
      .compile();
    flow = worker.get(ErkhetOpeningFlowService, { strict: false });
    sql = await connectAs('migrator');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    await http()
      .patch('/api/v1/erkhet/settings')
      .set(bearer(admin))
      .send({
        baseUrl: 'https://erkhet.test',
        companyId: COMPANY,
        username: 'tester',
        password: PASSWORD,
      })
      .expect(200);

    const partners = partnersApi(app, admin);
    paid = (await partners.customer({ code: '88101', name: 'Төлсөн дэлгүүр' })).id;
    owing = (await partners.customer({ code: '88102', name: 'Өртэй дэлгүүр' })).id;
    settled = (await partners.supplier({ code: '88201', name: 'Төлсөн нийлүүлэгч' })).id;
    late = (await partners.supplier({ code: '88202', name: 'Хожуу падаантай' })).id;

    // The opening as it was loaded.
    const imports = importsApi(app, admin);
    const job = await imports.check(
      'FIN_OPENING',
      [
        { account: '120101', party: '88101', debit: '694800' },
        { account: '120101', party: '88102', debit: '300' },
        { account: '310101', party: '88201', credit: '500' },
        { account: '310101', party: '88202', credit: '1000' },
        { account: '511020', credit: '693600' },
      ],
      { openingOptions: { date: DAY } },
    );
    expect(job).toMatchObject({ errorRows: 0 });
    expect((await imports.commit(job.id)).status).toBe('COMMITTED');

    // Entered in Bto afterwards with a day before the opening: Bto's own payable.
    const finance = financeApi(app, admin);
    const payable = await finance.account('310101');
    const expense = await finance.account('730101');
    await finance
      .journal({
        entryDate: '2026-12-04',
        description: 'Хожуу бүртгэсэн орлого',
        lines: [
          { accountId: expense.id, debit: '250' },
          { accountId: payable.id, credit: '250', supplierId: late },
        ],
      })
      .expect(201);

    // Erkhet since: 88101 paid and 88201 was paid (both gone from its report), 88102 owes 200.
    erkhet.accounts = [
      ['120101', '200.00'],
      ['310101', '-1000.00'],
      ['511020', '-693600.00'],
    ];
    erkhet.parties = { '120101': [['88102', '200.00']], '310101': [['88202', '-1000.00']] };
  });

  afterAll(async () => {
    await sql.end();
    await worker.close();
    await app.close();
  });

  it('finds the parties Erkhet settled to zero, and leaves a document of Bto’s own alone', async () => {
    const diffs = await runOnce(false);
    expect(of(diffs, '120101', '88101')).toMatchObject({ erkhet: '0.00', state: 'FOUND' });
    expect(of(diffs, '120101', '88102')).toMatchObject({ bto: '300.00', state: 'FOUND' });
    expect(of(diffs, '310101', '88201')).toMatchObject({ erkhet: '0.00', state: 'FOUND' });
    expect(of(diffs, '310101', '88202')).toMatchObject({ bto: '-1000.00', state: 'AGREED' });
    expect(diffs.find((diff) => diff.account === '730101')?.state ?? 'AGREED').toBe('AGREED');
    expect(await balanceOf('120101', `customer:${paid}`)).toBe('694800.00');
  });

  it('corrects them once; the late document’s payable stays, a repeat posts nothing', async () => {
    const diffs = await runOnce(true);
    expect(diffs.filter((diff) => diff.state === 'NO_PARTY')).toEqual([]);
    expect(await balanceOf('120101', `customer:${paid}`)).toBe('0.00');
    expect(await balanceOf('120101', `customer:${owing}`)).toBe('200.00');
    expect(await balanceOf('310101', `supplier:${settled}`)).toBe('0.00');
    expect(await balanceOf('310101', `supplier:${late}`)).toBe('-1250.00');
    const again = await runOnce(true);
    expect(again.filter((diff) => diff.state === 'CORRECTED')).toEqual([]);
    expect(await balanceOf('310101', `supplier:${late}`)).toBe('-1250.00');
  });
});
