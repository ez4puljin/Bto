import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_ME, json, type Me, renderApp, signedIn } from '@/test/render-app';

// The payroll's papers (owner 2026-12-22): a position's KPIs, and a month's pay by position.

type Schemas = components['schemas'];

const text = mn.payroll.web.print;
const ACCOUNTANT: Me = { ...ADMIN_ME, permissions: ['hr.payroll.view'], roles: [] };

const item = (
  name: string,
  over: Partial<Schemas['PayrollPositionPay']['items'][number]>,
): Schemas['PayrollPositionPay']['items'][number] => ({
  key: name,
  name,
  source: 'MANUAL',
  amount: '100.00',
  sort: 1,
  thresholdPercent: '0',
  evaluatorKind: 'AUTO',
  evaluatorUserId: null,
  evaluatorName: null,
  frequency: 'MONTHLY',
  rule: 'SCORE',
  prizes: [],
  unitCut: null,
  ...over,
});
const CASHIER: Schemas['PayrollPositionPay'] = {
  positionId: 4,
  name: 'Кассчин',
  archivedAt: null,
  employeeCount: 2,
  baseSalary: '6000.00',
  deductAttendance: true,
  monthlyRun: true,
  items: [
    item('Төлөвлөгөө', { source: 'SALES_PLAN', thresholdPercent: '95', amount: '2000.00' }),
    item('Устгал', { source: 'TILL_VOIDS', unitCut: '50.00', amount: '1000.00' }),
    item('Цэвэрлэгээ', { evaluatorKind: 'MANAGER', frequency: 'DAILY', amount: '1000.00' }),
  ],
  kpiMonthlyTotal: '4000.00',
  monthlyTotal: '10000.00',
  updatedAt: '2026-12-20T02:00:00.000Z',
  updatedByName: null,
};
const EMPTY: Schemas['PayrollPositionPay'] = {
  ...CASHIER,
  positionId: 5,
  name: 'Жолооч',
  items: [],
};

const kpi = (key: string, earned: string, scorePercent: string | null) => ({
  id: 1,
  key,
  name: key,
  source: 'MANUAL' as const,
  thresholdPercent: null,
  evaluatorKind: null,
  evaluatorName: null,
  frequency: 'MONTHLY' as const,
  rule: 'SCORE' as const,
  amount: '1000.00',
  scorePercent,
  basePercent: null,
  penaltyPercent: null,
  earned,
  basis: null,
  note: null,
  scoredByName: null,
  scoredAt: null,
});
const line = (
  over: Partial<Schemas['PayrollLine']> & { id: number; fullName: string; position: string },
): Schemas['PayrollLine'] => ({
  runId: 3,
  kind: 'MONTH',
  turnFrom: null,
  turnTo: null,
  month: '2026-12',
  runStatus: 'DRAFT',
  approvedAt: null,
  userId: over.id,
  divisionName: null,
  baseSalary: '5500.00',
  monthlySalary: '6000.00',
  salaryDays: 22,
  salaryMonthDays: 22,
  paysSocialInsurance: true,
  attendanceMeasured: true,
  workdays: 22,
  attendedDays: 20,
  lateDays: 0,
  attendanceCut: '500.00',
  attendanceBasis: null,
  items: [kpi('Төлөвлөгөө', '1000.00', '100'), kpi('Устгал', '0.00', null)],
  adjustments: [],
  sourceDeductions: [],
  advances: [],
  unscoredCount: 1,
  kpiTotal: '1000.00',
  taxableAdditions: '0.00',
  gross: '6500.00',
  siBase: '6500.00',
  employeeSi: '700.00',
  pitCredit: '0.00',
  pit: '500.00',
  advance: '0.00',
  otherAdditions: '0.00',
  deductions: '300.00',
  deductionsExpiry: '0.00',
  deductionsCount: '100.00',
  deductionsOther: '200.00',
  carried: '0.00',
  net: '5000.00',
  employerSi: '800.00',
  totalCost: '7300.00',
  ...over,
});
const SARAA = line({
  id: 1,
  fullName: 'Сараа',
  position: 'Кассчин',
  adjustments: [
    {
      id: 9,
      kind: 'DEDUCTION',
      name: 'Хувцас гээсэн',
      amount: '200.00',
      taxable: false,
      createdAt: '2026-12-20T02:00:00.000Z',
    },
  ],
});
const RUN: Schemas['PayrollRunDetail'] = {
  id: 3,
  kind: 'MONTH',
  turn: null,
  handoverCounts: [],
  month: '2026-12',
  status: 'DRAFT',
  note: null,
  settings: {
    latePenaltyPercent: '2',
    employeeSiPercent: '11.5',
    employerSiPercent: '12.5',
    minimumWage: '1',
    siCapMultiplier: '10',
    pitPercent: '10',
    pitCredits: [{ upTo: null, credit: '0' }],
  },
  attendanceTo: null,
  computedAt: '2026-12-20T02:00:00.000Z',
  createdAt: '2026-12-20T02:00:00.000Z',
  createdByName: null,
  submittedAt: null,
  submittedByName: null,
  approvedAt: null,
  approvedByName: null,
  reopenedAt: null,
  reopenedByName: null,
  reopenReason: null,
  lineCount: 3,
  unscoredCount: 1,
  totals: {
    baseSalary: '0.00',
    kpiTotal: '0.00',
    gross: '0.00',
    employeeSi: '0.00',
    employerSi: '0.00',
    pit: '0.00',
    advance: '0.00',
    otherAdditions: '0.00',
    deductions: '0.00',
    carried: '0.00',
    net: '0.00',
    totalCost: '0.00',
  },
  newDeductions: 0,
  lines: [
    SARAA,
    line({ id: 2, fullName: 'Болд', position: 'Кассчин', items: [kpi('Устгал', '950.00', '95')] }),
    line({ id: 3, fullName: 'Дорж', position: 'Жолооч', items: [], attendanceCut: '0.00' }),
  ],
};

const routes = {
  'GET /api/v1/payroll/positions': () => json([CASHIER, EMPTY]),
  'GET /api/v1/payroll/terms': () => json([]),
  'GET /api/v1/payroll/kpi-settings': () => json({ kpiFrom: '2026-12-23' }),
  'GET /api/v1/payroll/runs/3': () => json(RUN),
};

describe('the payroll on paper', () => {
  beforeEach(() => vi.stubGlobal('print', vi.fn()));
  afterEach(() => vi.unstubAllGlobals());

  it('prints a sheet per position with who rates each KPI and how it is computed', async () => {
    renderApp('/hr/payroll/positions/print', signedIn(ACCOUNTANT, routes));
    const sheet = within(
      await screen.findByRole('region', {
        name: text.positionTitle.replace('{{name}}', 'Кассчин'),
      }),
    );
    // A position without KPIs has nothing to print.
    expect(screen.getAllByRole('region')).toHaveLength(1);
    expect(sheet.getByText('10,000₮')).toBeInTheDocument();
    expect(sheet.getByText(text.since.replace('{{date}}', '2026-12-23'))).toBeInTheDocument();
    expect(
      sheet.getByText(text.howOf.SALES_PLAN.replace('{{percent}}', '95%')),
    ).toBeInTheDocument();
    expect(sheet.getByText(text.howOf.TILL_VOIDS.replace('{{cut}}', '50₮'))).toBeInTheDocument();
    const cleaning = within(sheet.getByText('Цэвэрлэгээ').closest('tr') as HTMLElement);
    expect(cleaning.getByText(mn.payroll.web.positions.evaluators.MANAGER)).toBeInTheDocument();
    expect(cleaning.getByText(text.howOf.RATINGS)).toBeInTheDocument();
  });

  it('prints a month by position: each KPI, the cuts and why', async () => {
    renderApp('/hr/payroll/runs/3/print', signedIn(ACCOUNTANT, routes));
    const title = (name: string) =>
      text.runTitle.replace('{{name}}', name).replace('{{month}}', '2026-12');
    const sheet = within(await screen.findByRole('region', { name: title('Кассчин') }));
    const saraa = sheet.getAllByText('Сараа')[0]!.closest('tr') as HTMLTableRowElement;
    // № · name · base before the cut · cut · KPI 1 · KPI 2 · KPI · gross · НДШ · ХХОАТ · … · net · sign
    expect([...saraa.cells].map((cell) => cell.textContent)).toEqual([
      '1',
      'Сараа',
      '6,000',
      '500',
      '1,000100%',
      `0${text.notScored}`,
      '1,000',
      '6,500',
      '700',
      '500',
      '300',
      '5,000',
      '',
    ]);
    // Болд has only the second KPI: it stands under the same number.
    const bold = sheet.getAllByText('Болд')[0]!.closest('tr') as HTMLTableRowElement;
    expect(bold.cells[4]).toHaveTextContent('');
    expect(bold.cells[5]).toHaveTextContent('95095%');
    expect(sheet.getByText('Хувцас гээсэн')).toBeInTheDocument();
    // The shortage of a count explains itself.
    expect(sheet.getAllByText(mn.payroll.web.line.deductionsCount)).toHaveLength(2);
    // One position alone.
    await userEvent
      .setup()
      .selectOptions(screen.getByRole('combobox', { name: text.position }), 'Жолооч');
    expect(await screen.findByRole('region', { name: title('Жолооч') })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: title('Кассчин') })).not.toBeInTheDocument();
  });

  it('prints a turn by the person and its days (ADR-0402)', async () => {
    const turn = { userId: 1, fullName: 'Сараа', from: '2026-12-01', to: '2026-12-09', days: 9 };
    const words = mn.payroll.web.turns;
    renderApp(
      '/hr/payroll/runs/3/print',
      signedIn(ACCOUNTANT, {
        ...routes,
        'GET /api/v1/payroll/runs/3': () =>
          json({ ...RUN, kind: 'TURN', turn, lines: [SARAA] } satisfies typeof RUN),
      }),
    );
    const sheet = within(
      await screen.findByRole('region', { name: words.printTitle.replace('{{name}}', 'Сараа') }),
    );
    expect(sheet.getByText('2026-12-01 – 2026-12-09')).toBeInTheDocument();
    expect(sheet.queryByText(text.facts.month)).not.toBeInTheDocument();
  });
});
