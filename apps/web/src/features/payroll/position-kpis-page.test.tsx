import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { bodyOf, calls } from '@/test/inventory-fixtures';
import { ADMIN_ME, json, type Me, renderApp, signedIn } from '@/test/render-app';

type Schemas = components['schemas'];

const text = mn.payroll.web.positions;
const HR: Me = {
  ...ADMIN_ME,
  id: 30,
  username: 'hr',
  fullName: 'Хүний нөөц Оюун',
  permissions: ['hr.payroll.view', 'hr.payroll.manage'],
  roles: [],
};

const CASHIER: Schemas['PayrollPositionPay'] = {
  positionId: 4,
  name: 'Ахлах кассчин',
  archivedAt: null,
  employeeCount: 2,
  baseSalary: '1000000.00',
  deductAttendance: false,
  monthlyRun: true,
  items: [
    {
      key: 'sales',
      name: 'Борлуулалт',
      source: 'MANUAL',
      amount: '200000.00',
      sort: 1,
      thresholdPercent: '80',
      evaluatorKind: 'MANAGER',
      evaluatorUserId: null,
      evaluatorName: null,
      frequency: 'MONTHLY',
      rule: 'SCORE',
      prizes: [],
      unitCut: null,
    },
  ],
  kpiMonthlyTotal: '200000.00',
  monthlyTotal: '1200000.00',
  updatedAt: '2026-12-20T02:00:00.000Z',
  updatedByName: 'Хүний нөөц Оюун',
};
const DRIVER: Schemas['PayrollPositionPay'] = {
  positionId: 5,
  name: 'Жолооч',
  archivedAt: null,
  employeeCount: 0,
  baseSalary: '0.00',
  deductAttendance: false,
  monthlyRun: true,
  items: [],
  kpiMonthlyTotal: '0.00',
  monthlyTotal: '0.00',
  updatedAt: null,
  updatedByName: null,
};

const routes = () => ({
  'GET /api/v1/payroll/positions': () => json([CASHIER, DRIVER]),
  'GET /api/v1/payroll/terms': () =>
    json([{ userId: 9, fullName: 'Дорж Бат', left: false, position: 'Менежер' }]),
  'PUT /api/v1/payroll/positions/4': () => json(CASHIER),
  'PUT /api/v1/payroll/positions/4/salaries': () => json({ applied: 2, position: CASHIER }),
});

describe('«Албан тушаалын KPI» (ADR-0378)', () => {
  it('lists each position’s base salary, KPI items with their threshold, and totals', async () => {
    renderApp(
      '/hr/payroll/positions',
      signedIn(HR, {
        ...routes(),
        'GET /api/v1/payroll/positions': () => json([CASHIER, { ...DRIVER, monthlyRun: false }]),
      }),
    );
    const row = within((await screen.findByText('Ахлах кассчин')).closest('tr') as HTMLElement);
    expect(row.queryByText(text.offMonthlyRun)).not.toBeInTheDocument();
    expect(row.getByText('Борлуулалт (80%)')).toBeInTheDocument();
    expect(row.getByText('1,000,000')).toBeInTheDocument();
    expect(row.getByText('200,000')).toBeInTheDocument();
    expect(row.getByText('1,200,000')).toBeInTheDocument();
    const empty = within(screen.getByText('Жолооч').closest('tr') as HTMLElement);
    expect(empty.getByText(text.none)).toBeInTheDocument();
    expect(empty.getByText(text.offMonthlyRun)).toBeInTheDocument();
    // Nobody holds the position: there is nobody to give its amounts to.
    expect(
      empty.getByRole('button', { name: text.applyFor.replace('{{name}}', 'Жолооч') }),
    ).toBeDisabled();
  });

  it('saves a position’s items with a threshold, a named evaluator and a frequency', async () => {
    const fetchMock = signedIn(HR, routes());
    renderApp('/hr/payroll/positions', fetchMock);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', {
        name: text.editFor.replace('{{name}}', 'Ахлах кассчин'),
      }),
    );
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: text.addItem }));
    const at = (key: string) => key.replace('{{index}}', '2');
    // Nothing is sent while the new row has no name.
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    expect(calls(fetchMock, 'PUT', '/api/v1/payroll/positions/4')).toHaveLength(0);
    await user.type(dialog.getByLabelText(at(text.itemNameFor)), 'Улирлын үнэлгээ');
    await user.type(dialog.getByLabelText(at(text.amountFor)), '150000');
    const threshold = dialog.getByLabelText(at(text.thresholdFor));
    await user.clear(threshold);
    await user.type(threshold, '50');
    await user.selectOptions(dialog.getByLabelText(at(text.evaluatorFor)), 'USER');
    // A named evaluator must be chosen.
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    expect(await dialog.findByText(mn.validation.kpiEvaluator)).toBeInTheDocument();
    await user.selectOptions(await dialog.findByLabelText(at(text.evaluatorUserFor)), '9');
    await user.selectOptions(dialog.getByLabelText(at(text.frequencyFor)), 'QUARTERLY');
    await user.click(dialog.getByRole('checkbox', { name: text.deductAttendance }));
    await user.click(dialog.getByRole('checkbox', { name: text.monthlyRun }));
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/payroll/positions/4')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/payroll/positions/4')[0])).toEqual({
      baseSalary: '1000000',
      deductAttendance: true,
      monthlyRun: false,
      items: [
        {
          key: 'sales',
          name: 'Борлуулалт',
          source: 'MANUAL',
          amount: '200000',
          sort: 1,
          thresholdPercent: '80',
          evaluatorKind: 'MANAGER',
          evaluatorUserId: null,
          frequency: 'MONTHLY',
          prizes: [],
          unitCut: null,
        },
        {
          name: 'Улирлын үнэлгээ',
          source: 'MANUAL',
          amount: '150000',
          sort: 2,
          thresholdPercent: '50',
          evaluatorKind: 'USER',
          evaluatorUserId: 9,
          frequency: 'QUARTERLY',
          prizes: [],
          unitCut: null,
        },
      ],
    });
  });

  it('takes a race’s prizes by place, the first not smaller than the next', async () => {
    const fetchMock = signedIn(HR, routes());
    renderApp('/hr/payroll/positions', fetchMock);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', {
        name: text.editFor.replace('{{name}}', 'Ахлах кассчин'),
      }),
    );
    const dialog = within(await screen.findByRole('dialog'));
    await user.selectOptions(
      dialog.getByLabelText(text.evaluatorFor.replace('{{index}}', '1')),
      'SALES_RACE',
    );
    const prize = (place: string) =>
      dialog.getByLabelText(text.prizeFor.replace('{{index}}', '1').replace('{{place}}', place));
    const save = () => user.click(dialog.getByRole('button', { name: mn.common.save }));
    await save();
    expect(await dialog.findByText(mn.validation.kpiPrizes)).toBeInTheDocument();
    await user.type(prize('1'), '3000');
    await user.click(dialog.getByRole('button', { name: text.addPlace }));
    await user.type(prize('2'), '5000');
    await save();
    expect(await dialog.findByText(mn.validation.kpiPrizesOrder)).toBeInTheDocument();
    await user.clear(prize('2'));
    await user.type(prize('2'), '1000');
    // A place added and left empty is not sent.
    await user.click(dialog.getByRole('button', { name: text.addPlace }));
    await save();
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/payroll/positions/4')).toHaveLength(1),
    );
    const body = (await bodyOf(calls(fetchMock, 'PUT', '/api/v1/payroll/positions/4')[0])) as {
      items: unknown[];
    };
    expect(body.items).toEqual([
      expect.objectContaining({
        source: 'SALES_RACE',
        evaluatorKind: 'AUTO',
        prizes: ['3000', '1000'],
      }),
    ]);
  });

  it('asks what each void takes off, and sends it only for such a measure (ADR-0392)', async () => {
    const fetchMock = signedIn(HR, routes());
    renderApp('/hr/payroll/positions', fetchMock);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', {
        name: text.editFor.replace('{{name}}', 'Ахлах кассчин'),
      }),
    );
    const dialog = within(await screen.findByRole('dialog'));
    const measure = dialog.getByLabelText(text.evaluatorFor.replace('{{index}}', '1'));
    const cut = () => dialog.queryByLabelText(text.unitCutFor.replace('{{index}}', '1'));
    expect(cut()).toBeNull();
    await user.selectOptions(measure, 'TILL_VOIDS');
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    expect(await dialog.findByText(mn.validation.kpiUnitCut)).toBeInTheDocument();
    await user.type(cut()!, '500');
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/payroll/positions/4')).toHaveLength(1),
    );
    const body = (await bodyOf(calls(fetchMock, 'PUT', '/api/v1/payroll/positions/4')[0])) as {
      items: unknown[];
    };
    expect(body.items).toEqual([
      expect.objectContaining({ source: 'TILL_VOIDS', evaluatorKind: 'AUTO', unitCut: '500' }),
    ]);
  });

  it('gives the holders the position’s amounts from next month unless told otherwise', async () => {
    const fetchMock = signedIn(HR, routes());
    renderApp('/hr/payroll/positions', fetchMock);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', {
        name: text.applyFor.replace('{{name}}', 'Ахлах кассчин'),
      }),
    );
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: text.apply }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/payroll/positions/4/salaries')).toHaveLength(1),
    );
    expect(
      await bodyOf(calls(fetchMock, 'PUT', '/api/v1/payroll/positions/4/salaries')[0]),
    ).toEqual({ effective: 'NEXT_MONTH' });
  });

  it('shows a payroll reader the list without any edit', async () => {
    const viewer: Me = { ...HR, permissions: ['hr.payroll.view'] };
    renderApp('/hr/payroll/positions', signedIn(viewer, routes()));
    expect(await screen.findByText('Ахлах кассчин')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: text.editFor.replace('{{name}}', 'Ахлах кассчин') }),
    ).toBeNull();
  });
});
