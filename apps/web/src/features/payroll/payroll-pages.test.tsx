import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { bodyOf, calls } from '@/test/inventory-fixtures';
import { ADMIN_ME, findSidebar, json, type Me, renderApp, signedIn } from '@/test/render-app';

type Schemas = components['schemas'];

const STAMP = '2026-11-20T02:00:00.000Z';
const HR: Me = {
  ...ADMIN_ME,
  id: 30,
  username: 'hr',
  fullName: 'Хүний нөөц Оюун',
  permissions: ['hr.payroll.view', 'hr.payroll.manage', 'hr.payroll.score'],
  roles: [],
};
const ACCOUNTANT: Me = {
  ...HR,
  id: 32,
  username: 'accountant',
  permissions: ['hr.payroll.view', 'hr.payroll.approve'],
};
const SCORER: Me = { ...HR, id: 31, username: 'scorer', permissions: ['hr.payroll.score'] };

const SETTINGS: Schemas['PayrollSettings'] = {
  latePenaltyPercent: '2',
  employeeSiPercent: '11.5',
  employerSiPercent: '12.5',
  minimumWage: '792000',
  siCapMultiplier: '10',
  pitPercent: '10',
  pitCredits: [{ upTo: null, credit: '0' }],
};
const TOTALS: Schemas['PayrollRunTotals'] = {
  baseSalary: '1000000.00',
  kpiTotal: '273800.00',
  gross: '1273800.00',
  employeeSi: '146487.00',
  employerSi: '159225.00',
  pit: '112731.30',
  advance: '100000.00',
  otherAdditions: '0.00',
  deductions: '0.00',
  carried: '0.00',
  net: '914581.70',
  totalCost: '1433025.00',
};
const line = (scored: boolean): Schemas['PayrollLine'] => ({
  id: 7,
  runId: 3,
  kind: 'MONTH',
  turnFrom: null,
  turnTo: null,
  month: '2026-11',
  runStatus: 'DRAFT',
  approvedAt: null,
  userId: 5,
  fullName: 'Кассчин Сараа',
  position: 'Кассчин',
  divisionName: 'Супермаркет',
  baseSalary: '1000000.00',
  monthlySalary: '1000000.00',
  salaryDays: 22,
  salaryMonthDays: 22,
  paysSocialInsurance: true,
  attendanceMeasured: true,
  workdays: 22,
  attendedDays: 20,
  lateDays: 2,
  attendanceCut: '0.00',
  attendanceBasis: null,
  items: [
    {
      id: 12,
      key: 'kpi',
      name: 'KPI',
      source: 'MANUAL',
      thresholdPercent: null,
      evaluatorKind: null,
      evaluatorName: null,
      frequency: 'MONTHLY',
      rule: 'SCORE',
      amount: '273800.00',
      scorePercent: scored ? '100' : null,
      basePercent: null,
      penaltyPercent: null,
      earned: scored ? '273800.00' : '0.00',
      basis: null,
      note: null,
      scoredByName: null,
      scoredAt: null,
    },
  ],
  adjustments: [],
  sourceDeductions: [],
  advances: [],
  unscoredCount: scored ? 0 : 1,
  kpiTotal: '273800.00',
  taxableAdditions: '0.00',
  gross: '1273800.00',
  siBase: '1273800.00',
  employeeSi: '146487.00',
  pitCredit: '0.00',
  pit: '112731.30',
  advance: '100000.00',
  otherAdditions: '0.00',
  deductions: '0.00',
  deductionsExpiry: '0.00',
  deductionsCount: '0.00',
  deductionsOther: '0.00',
  carried: '0.00',
  net: '914581.70',
  employerSi: '159225.00',
  totalCost: '1433025.00',
});
const run = (
  scored: boolean,
  status: Schemas['PayrollRunDetail']['status'] = 'DRAFT',
): Schemas['PayrollRunDetail'] => ({
  id: 3,
  kind: 'MONTH',
  turn: null,
  month: '2026-11',
  status,
  note: null,
  settings: SETTINGS,
  attendanceTo: null,
  computedAt: STAMP,
  createdAt: STAMP,
  createdByName: null,
  submittedAt: status === 'REVIEW' ? STAMP : null,
  submittedByName: status === 'REVIEW' ? 'Хүний нөөц Номин' : null,
  approvedAt: null,
  approvedByName: null,
  reopenedAt: null,
  reopenedByName: null,
  reopenReason: null,
  lineCount: 1,
  unscoredCount: scored ? 0 : 1,
  totals: TOTALS,
  newDeductions: 0,
  handoverCounts: [],
  lines: [line(scored)],
});
/** The same pay as one person's turn (ADR-0402), with its handover stocktake. */
const turnRun = (
  changes: Partial<Schemas['PayrollRunDetail']> = {},
): Schemas['PayrollRunDetail'] => ({
  ...run(true),
  kind: 'TURN',
  turn: { userId: 5, fullName: 'Кассчин Сараа', from: '2026-11-01', to: '2026-11-09', days: 9 },
  handoverCounts: [
    { id: 4, number: 'ТО-4', day: '2026-11-10', warehouseName: 'Заал', finished: false },
  ],
  lines: [{ ...line(true), kind: 'TURN', turnFrom: '2026-11-01', turnTo: '2026-11-09' }],
  ...changes,
});
const TURN_PEOPLE: Schemas['PayrollTurnPerson'][] = [
  {
    userId: 5,
    fullName: 'Кассчин Сараа',
    position: 'Кассчин',
    hasTerms: true,
    paidTo: null,
    unpaid: [
      { from: '2026-10-01', to: '2026-10-12', workedDays: 11, running: false },
      { from: '2026-11-15', to: '2026-11-20', workedDays: 6, running: true },
    ],
  },
  {
    userId: 6,
    fullName: 'Кассчин Дорж',
    position: 'Кассчин',
    hasTerms: false,
    paidTo: null,
    unpaid: [{ from: '2026-10-13', to: '2026-10-20', workedDays: 8, running: false }],
  },
];
const SCORING: Schemas['PayrollScoring'] = {
  runId: 3,
  month: '2026-11',
  status: 'DRAFT',
  lines: [
    {
      lineId: 7,
      userId: 5,
      fullName: 'Кассчин Сараа',
      position: 'Кассчин',
      divisionName: 'Супермаркет',
      attendanceMeasured: true,
      workdays: 22,
      attendedDays: 20,
      lateDays: 2,
      items: [
        {
          itemId: 12,
          name: 'KPI',
          thresholdPercent: null,
          evaluatorKind: null,
          evaluatorName: null,
          frequency: 'MONTHLY',
          scorePercent: null,
          note: null,
          scoredByName: null,
          scoredAt: null,
        },
      ],
    },
  ],
};

const routes = (scored: boolean, status: Schemas['PayrollRunDetail']['status'] = 'DRAFT') => ({
  'GET /api/v1/payroll/source-deductions': () => json([]),
  'GET /api/v1/payroll/runs': () => json([]),
  'GET /api/v1/payroll/runs/3': () => json(run(scored, status)),
  'GET /api/v1/payroll/scoring/runs': () =>
    json([{ runId: 3, month: '2026-11', status: 'DRAFT', manualCount: 1, unscoredCount: 1 }]),
  'GET /api/v1/payroll/scoring/runs/3': () => json(SCORING),
  'PUT /api/v1/payroll/scoring/runs/3/scores': () => json(SCORING),
  'POST /api/v1/payroll/runs/3/submit': () => json(run(true, 'REVIEW')),
  'POST /api/v1/payroll/runs/3/approve': () => json(run(true, 'APPROVED')),
  'POST /api/v1/payroll/runs/3/lines/7/adjustments': () => json(line(true)),
});
const attendance = mn.payroll.web.line.attendanceDays
  .replace('{{workdays}}', '22')
  .replace('{{attended}}', '20')
  .replace('{{late}}', '2');

const payTerms = (changes: Partial<Schemas['PayrollTerms']> = {}): Schemas['PayrollTerms'] => ({
  userId: 5,
  fullName: 'Кассчин Сараа',
  positionId: 2,
  position: 'Кассчин',
  divisionId: null,
  divisionName: null,
  left: false,
  hasTerms: true,
  active: true,
  onMonthlyRun: true,
  baseSalary: '1000000.00',
  kpiAmount: '300000.00',
  monthlyTotal: '1300000.00',
  salaryEffectiveMonth: '2026-11',
  salaryMonth: '2026-11',
  nextBaseSalary: null,
  nextKpiAmount: null,
  nextEffectiveMonth: null,
  paysSocialInsurance: true,
  bankName: null,
  bankAccount: null,
  bankHolder: null,
  registerNo: null,
  history: [
    {
      effectiveMonth: '2026-11',
      baseSalary: '1000000.00',
      kpiAmount: '300000.00',
      total: '1300000.00',
    },
  ],
  updatedAt: null,
  ...changes,
});
const termsRoutes = (terms: Schemas['PayrollTerms']) => ({
  'GET /api/v1/payroll/terms': () => json([terms]),
  'GET /api/v1/payroll/banks': () => json({ banks: ['Хаан банк', 'Голомт банк'] }),
  'GET /api/v1/hr/divisions': () => json([]),
  'PUT /api/v1/payroll/terms/5': () => json(terms),
  'PUT /api/v1/payroll/terms/5/salary': () => json(terms),
});
const staff = mn.payroll.web.staff;

describe('payroll pages (ADR-0235, ADR-0359)', () => {
  it('says who is paid outside the month (ADR-0400)', async () => {
    renderApp('/hr/payroll/terms', signedIn(HR, termsRoutes(payTerms({ onMonthlyRun: false }))));
    const row = within((await screen.findByText('Кассчин Сараа')).closest('tr') as HTMLElement);
    expect(row.getByText(mn.payroll.web.terms.statusOffRun)).toBeInTheDocument();
    expect(row.queryByText(mn.payroll.web.terms.statusActive)).not.toBeInTheDocument();
  });

  it('lists each employee’s base, KPI and total, with the bank or «Дансгүй»', async () => {
    const fetchMock = signedIn(
      HR,
      termsRoutes(payTerms({ bankName: 'Хаан банк', bankAccount: '5012345678' })),
    );
    renderApp('/hr/payroll/terms', fetchMock);
    expect(await screen.findByText('Кассчин Сараа')).toBeInTheDocument();
    expect(screen.getByText('1,300,000')).toBeInTheDocument();
    // The account shows masked on the list.
    expect(screen.getByText('••••5678')).toBeInTheDocument();
    expect(screen.queryByText('5012345678')).toBeNull();
  });

  it('saves a salary change from next month by default, base and KPI together', async () => {
    const fetchMock = signedIn(HR, termsRoutes(payTerms()));
    renderApp('/hr/payroll/terms?user=5', fetchMock);
    const dialog = within(await screen.findByRole('dialog'));
    const base = dialog.getByRole('textbox', { name: staff.base });
    expect(base).toHaveValue('1,000,000');
    expect(dialog.getByRole('textbox', { name: staff.kpi })).toHaveValue('300,000');
    expect(
      dialog.getByRole('tab', {
        name: staff.effectiveOptions.NEXT_MONTH.replace('{{month}}', '2026-12'),
      }),
    ).toHaveAttribute('aria-selected', 'true');
    const user = userEvent.setup();
    await user.clear(base);
    await user.type(base, '1250000');
    await user.click(dialog.getByRole('button', { name: staff.saveSalary }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/payroll/terms/5/salary')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/payroll/terms/5/salary')[0])).toEqual({
      baseSalary: '1250000',
      kpiAmount: '300000',
      effective: 'NEXT_MONTH',
    });
    expect(calls(fetchMock, 'PUT', '/api/v1/hr/positions/2')).toHaveLength(0);
  });

  it('puts a change into this month’s payroll when chosen', async () => {
    const fetchMock = signedIn(HR, termsRoutes(payTerms()));
    renderApp('/hr/payroll/terms?user=5', fetchMock);
    const dialog = within(await screen.findByRole('dialog'));
    const user = userEvent.setup();
    await user.click(
      dialog.getByRole('tab', {
        name: staff.effectiveOptions.THIS_MONTH.replace('{{month}}', '2026-11'),
      }),
    );
    const kpi = dialog.getByRole('textbox', { name: staff.kpi });
    await user.clear(kpi);
    await user.type(kpi, '0');
    await user.click(dialog.getByRole('button', { name: staff.saveSalary }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/payroll/terms/5/salary')).toHaveLength(1),
    );
    expect(
      await bodyOf(calls(fetchMock, 'PUT', '/api/v1/payroll/terms/5/salary')[0]),
    ).toMatchObject({ kpiAmount: '0', effective: 'THIS_MONTH' });
  });

  it('saves insurance and the bank account, refusing an account that is no account', async () => {
    const fetchMock = signedIn(HR, termsRoutes(payTerms()));
    renderApp('/hr/payroll/terms?user=5', fetchMock);
    const dialog = within(await screen.findByRole('dialog'));
    const user = userEvent.setup();
    await user.click(dialog.getByRole('switch', { name: mn.payroll.web.terms.insured }));
    await user.selectOptions(await dialog.findByLabelText(staff.bank), 'Хаан банк');
    const account = dialog.getByLabelText(staff.account);
    await user.type(account, '12-34');
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    expect(await dialog.findByText(mn.validation.bankAccount)).toBeInTheDocument();
    expect(calls(fetchMock, 'PUT', '/api/v1/payroll/terms/5')).toHaveLength(0);
    await user.clear(account);
    await user.type(account, '5012 3456-78');
    // The register number is two Cyrillic letters and eight digits, typed loosely.
    const register = dialog.getByLabelText(staff.registerNo);
    await user.type(register, 'AB1');
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    expect(await dialog.findByText(mn.validation.registerNo)).toBeInTheDocument();
    await user.clear(register);
    await user.type(register, 'уб 12345678');
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    await waitFor(() => expect(calls(fetchMock, 'PUT', '/api/v1/payroll/terms/5')).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/payroll/terms/5')[0])).toEqual({
      paysSocialInsurance: false,
      active: true,
      bankName: 'Хаан банк',
      bankAccount: '5012345678',
      bankHolder: null,
      registerNo: 'УБ12345678',
    });
  });

  it('shows payroll readers the salary without any edit', async () => {
    const viewer: Me = { ...HR, permissions: ['hr.payroll.view'] };
    const fetchMock = signedIn(
      viewer,
      termsRoutes(
        payTerms({ nextBaseSalary: '0.00', nextKpiAmount: '0.00', nextEffectiveMonth: '2026-12' }),
      ),
    );
    renderApp('/hr/payroll/terms?user=5', fetchMock);
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByRole('textbox', { name: staff.base })).toBeNull();
    expect(dialog.queryByRole('button', { name: staff.saveSalary })).toBeNull();
    expect(dialog.queryByRole('button', { name: mn.common.save })).toBeNull();
    expect(dialog.getByLabelText(staff.account)).toBeDisabled();
  });

  it('shows a scorer the scoring and the ratings only', async () => {
    renderApp('/hr/payroll/scoring', signedIn(SCORER, routes(false)));
    const sidebar = within(await findSidebar());
    expect(
      await sidebar.findByRole('link', { name: mn.payroll.web.nav.scoring }),
    ).toBeInTheDocument();
    expect(sidebar.queryByRole('link', { name: mn.payroll.web.nav.runs })).toBeNull();
    expect(sidebar.queryByRole('link', { name: mn.payroll.web.nav.settings })).toBeNull();
  });

  it('keeps «Батлах» shut while a manual score is missing, and names who lacks it', async () => {
    renderApp('/hr/payroll/runs/3', signedIn(HR, routes(false)));
    expect(
      await screen.findByText(mn.payroll.web.run.unscoredTitle.replace('{{count}}', '1')),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Кассчин Сараа' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: mn.payroll.web.run.submit })).toBeDisabled();
    // The sheet shows whole tögrög with thousands, and the employer's share in the totals row.
    const table = within(screen.getByRole('table'));
    expect(table.getAllByText('914,582').length).toBeGreaterThan(0);
    expect(table.getAllByText('159,225').length).toBeGreaterThan(0);
  });

  it('shows the workdays under «Тогтмол цалин» only when the salary is split', async () => {
    const joined = run(false);
    joined.lines = [
      { ...line(false), baseSalary: '500000.00', salaryDays: 11, salaryMonthDays: 22 },
      { ...line(false), id: 8, userId: 6, fullName: 'Бүтэн сар' },
    ];
    renderApp(
      '/hr/payroll/runs/3',
      signedIn(HR, { ...routes(false), 'GET /api/v1/payroll/runs/3': () => json(joined) }),
    );
    const table = within(await screen.findByRole('table'));
    const fraction = mn.payroll.salaryDays.replace('{{days}}', '11').replace('{{total}}', '22');
    expect(await table.findAllByText(fraction)).toHaveLength(1);
    expect(table.getAllByText('500,000').length).toBeGreaterThan(0);
    expect(table.queryByText(/22 \/ 22/)).toBeNull();
  });

  it('shows the deductions by group, what moves to next month and a net in red (ADR-0359 #6–#9)', async () => {
    const short = run(true);
    short.newDeductions = 2;
    short.lines = [
      {
        ...line(true),
        advance: '1100000.00',
        deductions: '0.00',
        deductionsExpiry: '0.00',
        deductionsOther: '0.00',
        carried: '45000.00',
        net: '-85418.30',
        sourceDeductions: [
          {
            id: 40,
            name: mn.payroll.web.sourceDeductions.kinds.CARRY_OVER,
            sourceKind: 'CARRY_OVER',
            carriedGroup: 'EXPIRY',
            sourceReference: '2026-10',
            amount: '45000.00',
          },
        ],
      },
    ];
    renderApp(
      '/hr/payroll/runs/3?line=7',
      signedIn(HR, { ...routes(true), 'GET /api/v1/payroll/runs/3': () => json(short) }),
    );
    expect(
      await screen.findByText(mn.payroll.web.run.newDeductions.replace('{{count}}', '2')),
    ).toBeInTheDocument();
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(mn.payroll.web.line.carried)).toBeInTheDocument();
    expect(dialog.getByText(mn.payroll.web.line.carriedHint)).toBeInTheDocument();
    expect(dialog.getByText(mn.payroll.web.line.negativeNet)).toBeInTheDocument();
    expect(dialog.getByText(mn.payroll.web.sourceDeductions.kinds.CARRY_OVER)).toBeInTheDocument();
  });

  it('sends a fully scored run for review; HR has no «Батлах» (ADR-0359 #10)', async () => {
    const fetchMock = signedIn(HR, routes(true));
    renderApp('/hr/payroll/runs/3', fetchMock);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: mn.payroll.web.run.submit }));
    expect(screen.queryByRole('button', { name: mn.payroll.web.run.approve })).toBeNull();
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(
      dialog.getByRole('button', { name: mn.payroll.web.run.confirm.submit.action }),
    );
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/payroll/runs/3/submit')).toHaveLength(1),
    );
  });

  it('lets the accountant approve a run under review after asking', async () => {
    const fetchMock = signedIn(ACCOUNTANT, routes(true, 'REVIEW'));
    renderApp('/hr/payroll/runs/3', fetchMock);
    const user = userEvent.setup();
    expect(await screen.findByText(/Хүний нөөц Номин/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: mn.payroll.web.run.submit })).toBeNull();
    await user.click(await screen.findByRole('button', { name: mn.payroll.web.run.approve }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(
      dialog.getByRole('button', { name: mn.payroll.web.run.confirm.approve.action }),
    );
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/payroll/runs/3/approve')).toHaveLength(1),
    );
  });

  it('offers the insurance, tax and bank lists of an approved month only (ADR-0359 #11)', async () => {
    const reports = mn.payroll.web.run.reports;
    const draft = signedIn(ACCOUNTANT, routes(true, 'REVIEW'));
    renderApp('/hr/payroll/runs/3', draft);
    expect(await screen.findByRole('button', { name: mn.payroll.web.run.approve })).toBeVisible();
    expect(screen.queryByRole('button', { name: reports.menu })).toBeNull();
    cleanup();

    const original = URL.createObjectURL;
    const revoke = URL.revokeObjectURL;
    const created: Blob[] = [];
    URL.createObjectURL = (blob: Blob) => {
      created.push(blob);
      return 'blob:bank';
    };
    URL.revokeObjectURL = () => undefined;
    try {
      const fetchMock = signedIn(ACCOUNTANT, {
        ...routes(true, 'APPROVED'),
        'GET /api/v1/payroll/runs/3/bank-transfer.xlsx': () =>
          new Response(new Blob(['xlsx']), { status: 200 }),
      });
      renderApp('/hr/payroll/runs/3', fetchMock);
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: reports.menu }));
      await user.click(await screen.findByRole('menuitem', { name: reports.bankTransfer }));
      await waitFor(() => expect(created).toHaveLength(1));
      expect(calls(fetchMock, 'GET', '/api/v1/payroll/runs/3/bank-transfer.xlsx')).toHaveLength(1);
    } finally {
      URL.createObjectURL = original;
      URL.revokeObjectURL = revoke;
    }
  });

  it('shows the salary of missed hours day by day, and whose days have no shift (ADR-0391)', async () => {
    const cut = mn.payroll.cut;
    const late: Schemas['PayrollLine'] = {
      ...line(true),
      attendanceCut: '40293.04',
      attendanceBasis: {
        from: '2026-11-01',
        to: '2026-11-30',
        monthMinutes: 10_920,
        missedMinutes: 440,
        days: [
          { date: '2026-11-04', kind: 'ABSENT', minutes: 420 },
          { date: '2026-11-05', kind: 'LATE', minutes: 20 },
        ],
        unplannedDays: 3,
      },
    };
    renderApp(
      '/hr/payroll/runs/3?line=7',
      signedIn(HR, {
        ...routes(true),
        'GET /api/v1/payroll/runs/3': () => json({ ...run(true), lines: [late] }),
      }),
    );
    const dialog = within(await screen.findByRole('dialog'));
    const days = within(dialog.getByRole('region', { name: cut.title }));
    const [absent, tardy] = days.getAllByRole('listitem');
    expect(absent).toHaveTextContent('2026.11.04');
    expect(absent).toHaveTextContent(cut.kinds.ABSENT);
    expect(absent).toHaveTextContent('38,462');
    expect(tardy).toHaveTextContent(cut.kinds.LATE);
    expect(tardy).toHaveTextContent('1,832');
    expect(days.getByText(cut.unplanned.replace('{{days}}', '3'))).toBeInTheDocument();
    expect(dialog.getByText('−40,293')).toBeInTheDocument();
    expect(
      screen.getByText(cut.unplannedAll.replace('{{count}}', '1'), { ignore: false }),
    ).toBeInTheDocument();
  });

  it('adds a bonus with its description, always taxed with the pay (ADR-0359 #5)', async () => {
    const fetchMock = signedIn(HR, routes(true));
    renderApp('/hr/payroll/runs/3?line=7', fetchMock);
    const user = userEvent.setup();
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(attendance)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: mn.payroll.web.line.addBonus }));
    expect(calls(fetchMock, 'POST', '/api/v1/payroll/runs/3/lines/7/adjustments')).toHaveLength(0);
    await user.type(dialog.getByLabelText(mn.payroll.web.line.description), 'Шилдэг кассчин');
    await user.type(dialog.getByLabelText(mn.payroll.web.line.amount), '50000');
    await user.click(dialog.getByRole('button', { name: mn.payroll.web.line.addBonus }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/payroll/runs/3/lines/7/adjustments')).toHaveLength(
        1,
      ),
    );
    const request = calls(fetchMock, 'POST', '/api/v1/payroll/runs/3/lines/7/adjustments')[0];
    expect(await bodyOf(request)).toEqual({
      kind: 'ADDITION',
      name: 'Шилдэг кассчин',
      amount: '50000',
      taxable: true,
    });
  });

  it('lets a scorer enter a score with no amount on the page', async () => {
    const fetchMock = signedIn(SCORER, routes(false));
    renderApp('/hr/payroll/scoring', fetchMock);
    const user = userEvent.setup();
    const score = await screen.findByRole('textbox', {
      name: mn.payroll.web.scoring.scoreFor
        .replace('{{name}}', 'Кассчин Сараа')
        .replace('{{item}}', 'KPI'),
    });
    expect(screen.queryByText(/₮/)).toBeNull();
    // The month's attendance stands beside the KPI percent (ADR-0359 #4).
    expect(screen.getByText(attendance)).toBeInTheDocument();
    await user.type(score, '50');
    await user.click(screen.getByRole('button', { name: mn.payroll.web.scoring.save }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/payroll/scoring/runs/3/scores')).toHaveLength(1),
    );
    const request = calls(fetchMock, 'PUT', '/api/v1/payroll/scoring/runs/3/scores')[0];
    expect(await bodyOf(request)).toEqual({
      scores: [{ itemId: 12, scorePercent: '50', note: null }],
    });
  });
});

it('shows pending sale losses and return credits and explicitly assigns a payroll month', async () => {
  const source = {
    id: 8,
    name: mn.payroll.web.sourceDeductions.title,
    sourceKind: 'EXPIRY_SALE',
    sourceKey: 'expiry:POS:sale:line:7',
    sourceReference: 'expiry:1/markdown:7',
    userId: 5,
    amount: '1200.00',
    requestedMonth: null,
    assignedMonth: null,
    reversesId: null,
    state: 'NEEDS_MONTH',
    createdAt: STAMP,
    settlements: [],
  };
  const refund = {
    ...source,
    id: 9,
    sourceKind: 'EXPIRY_RETURN',
    amount: '-300.00',
    reversesId: 8,
  };
  const fetchMock = signedIn(HR, {
    ...routes(true),
    'GET /api/v1/payroll/terms': () => json([payTerms()]),
    'GET /api/v1/payroll/source-deductions': () => json([source, refund]),
    'PUT /api/v1/payroll/source-deductions/8/month': () => json([source, refund]),
  });
  renderApp('/hr/payroll/runs', fetchMock);
  await screen.findByText(mn.payroll.web.sourceDeductions.refund);
  expect(screen.getAllByText(mn.payroll.web.sourceDeductions.states.NEEDS_MONTH)).toHaveLength(2);
  expect(
    screen.getAllByRole('link', {
      name: mn.payroll.web.sourceDeductions.sourceLabel
        .replace('{{item}}', '1')
        .replace('{{markdown}}', '7'),
    })[0],
  ).toHaveAttribute('href', '/inventory/expiry?item=1');
  const user = userEvent.setup();
  await user.click(
    screen.getAllByRole('button', { name: mn.payroll.web.sourceDeductions.assign })[0]!,
  );
  const dialog = within(await screen.findByRole('dialog'));
  const month = dialog.getByLabelText<HTMLInputElement>(mn.payroll.web.sourceDeductions.month);
  await user.clear(month);
  await user.type(month, '2026-01');
  const chosen = month.value;
  await user.click(dialog.getByRole('button', { name: mn.common.save }));
  await waitFor(() =>
    expect(calls(fetchMock, 'PUT', '/api/v1/payroll/source-deductions/8/month')).toHaveLength(1),
  );
  expect(
    await bodyOf(calls(fetchMock, 'PUT', '/api/v1/payroll/source-deductions/8/month')[0]),
  ).toEqual({ month: chosen });
});

describe('the pay of a turn (ADR-0402)', () => {
  const text = mn.payroll.web.turns;
  const turnRoutes = (detail = turnRun()) => ({
    'GET /api/v1/payroll/turns': () => json([detail]),
    'GET /api/v1/payroll/turns/people': () => json(TURN_PEOPLE),
    'POST /api/v1/payroll/turns': () => json(detail, 201),
    'GET /api/v1/payroll/runs/3': () => json(detail),
    'PUT /api/v1/payroll/turns/3': () => json(detail),
    'DELETE /api/v1/payroll/turns/3': () => new Response(null, { status: 204 }),
  });

  it('lists the turns and the ones the punches show, and opens a pay with their days', async () => {
    const fetchMock = signedIn(HR, turnRoutes());
    renderApp('/hr/payroll/turns', fetchMock);
    const unpaid = within(await screen.findByRole('region', { name: text.unpaid }));
    expect(unpaid.getByText('2026-10-01 – 2026-10-12')).toBeInTheDocument();
    expect(unpaid.getAllByText(text.running)).toHaveLength(1);
    // Nobody is paid without a salary: Дорж has no button.
    expect(unpaid.getByText(text.noSalary)).toBeInTheDocument();
    const buttons = unpaid.getAllByRole('button', { name: text.open });
    expect(buttons).toHaveLength(2);
    const table = within(await screen.findByRole('table'));
    expect(table.getByRole('link', { name: 'Кассчин Сараа' })).toHaveAttribute(
      'href',
      '/hr/payroll/turns/3',
    );
    const user = userEvent.setup();
    await user.click(buttons[0] as HTMLElement);
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByLabelText(text.employee)).toHaveValue('5');
    expect(dialog.getByText(text.daysTotal.replace('{{days}}', '12'))).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: mn.payroll.web.runs.build }));
    await waitFor(() => expect(calls(fetchMock, 'POST', '/api/v1/payroll/turns')).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/payroll/turns')[0])).toEqual({
      userId: 5,
      from: '2026-10-01',
      to: '2026-10-12',
      note: null,
    });
    // The pay opens at once.
    expect(
      await screen.findByRole('heading', {
        name: text.runTitle.replace('{{name}}', 'Кассчин Сараа'),
      }),
    ).toBeInTheDocument();
  });

  it('fills the days of the oldest finished turn when a person is chosen', async () => {
    renderApp('/hr/payroll/turns?new=1', signedIn(HR, turnRoutes()));
    const dialog = within(await screen.findByRole('dialog'));
    const user = userEvent.setup();
    await user.click(dialog.getByRole('button', { name: mn.payroll.web.runs.build }));
    expect(await dialog.findByText(mn.validation.required)).toBeInTheDocument();
    expect(dialog.queryByRole('option', { name: 'Кассчин Дорж' })).toBeNull();
    await user.selectOptions(dialog.getByLabelText(text.employee), '5');
    expect(dialog.getByText(text.daysTotal.replace('{{days}}', '12'))).toBeInTheDocument();
  });

  it('waits for the handover stocktake before the pay is sent', async () => {
    renderApp('/hr/payroll/turns/3', signedIn(HR, turnRoutes()));
    expect(await screen.findByText(text.countWaiting)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: mn.payroll.web.run.submit })).toBeDisabled();
    cleanup();
    const finished = turnRun({
      handoverCounts: [
        { id: 4, number: 'ТО-4', day: '2026-11-10', warehouseName: 'Заал', finished: true },
      ],
    });
    renderApp('/hr/payroll/turns/3', signedIn(HR, turnRoutes(finished)));
    expect(await screen.findByText(text.countFinished)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: mn.payroll.web.run.submit })).toBeEnabled();
    cleanup();
    renderApp('/hr/payroll/turns/3', signedIn(HR, turnRoutes(turnRun({ handoverCounts: [] }))));
    expect(
      await screen.findByText(text.noCount.replace('{{to}}', '2026-11-09')),
    ).toBeInTheDocument();
  });

  it('removes a turn opened by mistake after asking, never one that was approved', async () => {
    const fetchMock = signedIn(HR, turnRoutes());
    renderApp('/hr/payroll/turns/3', fetchMock);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: text.remove.action }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(text.remove.description)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: text.remove.action }));
    await waitFor(() =>
      expect(calls(fetchMock, 'DELETE', '/api/v1/payroll/turns/3')).toHaveLength(1),
    );
    expect(await screen.findByRole('heading', { name: text.title })).toBeInTheDocument();
    cleanup();
    renderApp(
      '/hr/payroll/turns/3',
      signedIn(HR, turnRoutes(turnRun({ reopenedAt: STAMP, reopenReason: 'Алдаа' }))),
    );
    expect(await screen.findByRole('button', { name: text.changeDays })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: text.remove.action })).toBeNull();
  });

  it('gives an approved turn its bank list only: insurance and tax go by the month', async () => {
    renderApp(
      '/hr/payroll/turns/3',
      signedIn(ACCOUNTANT, turnRoutes(turnRun({ status: 'APPROVED', approvedAt: STAMP }))),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: mn.payroll.web.run.reports.menu }));
    expect(
      await screen.findByRole('menuitem', { name: mn.payroll.web.run.reports.bankTransfer }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('menuitem', { name: mn.payroll.web.run.reports.socialInsurance }),
    ).toBeNull();
  });
});
