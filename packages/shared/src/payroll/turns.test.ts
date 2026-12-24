import { describe, expect, it } from 'vitest';
import { Decimal } from '../money';
import {
  DEFAULT_PAYROLL_SETTINGS,
  kpiTurnSpan,
  laterPayslipTotals,
  type PayslipInput,
  payslipTotals,
  turnDays,
  turnPlanTarget,
  workedStretches,
} from './index';

const pay = (baseSalary: string, advance = '0'): PayslipInput => ({
  baseSalary,
  kpiEarned: [],
  taxableAdditions: '0',
  otherAdditions: '0',
  deductions: '0',
  advance,
  paysSocialInsurance: true,
});

describe('a turn (ADR-0402)', () => {
  it('counts both ends, across months too', () => {
    expect(turnDays('2026-03-07', '2026-03-15')).toBe(9);
    expect(turnDays('2026-03-28', '2026-04-03')).toBe(7);
  });

  it('earns the days before KPIs were counted whole', () => {
    expect(kpiTurnSpan('2026-03-07', '2026-03-15', '2026-03-23')).toEqual({
      from: null,
      to: '2026-03-15',
      fullDays: 9,
      monthDays: 9,
    });
    expect(kpiTurnSpan('2026-03-16', '2026-04-01', '2026-03-23')).toEqual({
      from: '2026-03-23',
      to: '2026-04-01',
      fullDays: 7,
      monthDays: 17,
    });
    expect(kpiTurnSpan('2026-03-24', '2026-04-01', '2026-03-23').from).toBe('2026-03-24');
    expect(kpiTurnSpan('2026-03-24', '2026-04-01', null).fullDays).toBe(0);
  });

  it('asks each month’s plan for the turn’s share of its days', () => {
    const plans = [
      { from: '2026-04-01', to: '2026-04-30', amount: '300' },
      { from: '2026-03-01', to: '2026-03-31', amount: '620' },
    ];
    const target = turnPlanTarget(plans, '2026-03-22', '2026-04-05');
    expect(target?.amount.toFixed(2)).toBe('250.00'); // 620 × 10/31 + 300 × 5/30
    expect(target?.parts).toEqual([
      { from: '2026-03-22', to: '2026-03-31' },
      { from: '2026-04-01', to: '2026-04-05' },
    ]);
  });

  it('says nothing while a day of the turn has no plan', () => {
    const march = [{ from: '2026-03-01', to: '2026-03-31', amount: '620' }];
    expect(turnPlanTarget(march, '2026-03-22', '2026-04-05')).toBeNull();
    expect(turnPlanTarget([], '2026-03-22', '2026-03-23')).toBeNull();
  });

  it('parts the worked days where a person was away', () => {
    expect(
      workedStretches(['2026-03-07', '2026-03-08', '2026-03-10', '2026-03-25', '2026-03-26']),
    ).toEqual([
      { from: '2026-03-07', to: '2026-03-10', days: 3 },
      { from: '2026-03-25', to: '2026-03-26', days: 2 },
    ]);
    expect(workedStretches([])).toEqual([]);
  });
});

describe('a second payslip in a month (ADR-0402)', () => {
  it('is the plain payslip when nothing was paid before', () => {
    const zero = new Decimal(0);
    const none = {
      gross: zero,
      siBase: zero,
      employeeSi: zero,
      employerSi: zero,
      pitCredit: zero,
      pit: zero,
    };
    const input = pay('500000');
    expect(laterPayslipTotals(input, DEFAULT_PAYROLL_SETTINGS, none)).toEqual(
      payslipTotals(input, DEFAULT_PAYROLL_SETTINGS),
    );
  });

  it('charges the month once: both payslips together owe what one payslip of both would', () => {
    for (const [first, second] of [
      ['500000', '700000'],
      ['1800000', '1800000'],
      ['9000000', '4000000'],
    ] as const) {
      const one = payslipTotals(pay(first), DEFAULT_PAYROLL_SETTINGS);
      const two = laterPayslipTotals(pay(second, '100000'), DEFAULT_PAYROLL_SETTINGS, one);
      const whole = payslipTotals(
        pay(new Decimal(first).plus(second).toFixed(2)),
        DEFAULT_PAYROLL_SETTINGS,
      );
      for (const key of ['siBase', 'employeeSi', 'employerSi', 'pitCredit', 'pit'] as const) {
        expect(one[key].plus(two[key]).toFixed(2)).toBe(whole[key].toFixed(2));
      }
      expect(one.net.plus(two.net).plus('100000').toFixed(2)).toBe(whole.net.toFixed(2));
    }
  });
});
