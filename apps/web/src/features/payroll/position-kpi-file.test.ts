import { describe, expect, it } from 'vitest';
import type { PayrollPositionPay } from './payroll-api';
import {
  importedItems,
  positionKpiFile,
  positionNamed,
  readPositionKpiFile,
} from './position-kpi-file';

const position = (values: Partial<PayrollPositionPay> = {}): PayrollPositionPay => ({
  positionId: 4,
  name: 'Худалдагч',
  archivedAt: null,
  employeeCount: 2,
  baseSalary: '1000.00',
  deductAttendance: true,
  monthlyRun: false,
  items: [
    {
      key: 'k1',
      name: 'Заавар биелүүлэх',
      source: 'MANUAL',
      amount: '200.00',
      sort: 1,
      thresholdPercent: '0',
      evaluatorKind: 'USER',
      evaluatorUserId: 9,
      evaluatorName: 'Дорж Бат',
      frequency: 'WEEKLY',
      rule: 'SCORE',
      prizes: [],
      unitCut: null,
    },
  ],
  kpiMonthlyTotal: '200.00',
  monthlyTotal: '1200.00',
  updatedAt: null,
  updatedByName: null,
  ...values,
});
const PEOPLE = [{ userId: 9, fullName: 'Дорж Бат', left: false }];

describe('positions’ KPI file (ADR-0385)', () => {
  it('comes back as it went out, evaluators by name', () => {
    const file = positionKpiFile(
      [position(), position({ positionId: 5, name: 'Жолооч', items: [] })],
      new Map([[9, 'Дорж Бат']]),
    );
    expect(file.positions).toHaveLength(1);
    expect(file.positions[0]?.items[0]?.evaluatorName).toBe('Дорж Бат');
    expect(readPositionKpiFile(JSON.stringify(file))).toEqual(file);
  });

  it('carries whether missed hours leave the salary, and reads a file that does not say', () => {
    const file = positionKpiFile([position()], new Map());
    expect(file.positions[0]).toMatchObject({ deductAttendance: true, monthlyRun: false });
    const { deductAttendance: _, monthlyRun: __, ...old } = file.positions[0]!;
    const read = readPositionKpiFile(JSON.stringify({ ...file, positions: [old] }));
    expect(read?.positions[0]?.deductAttendance).toBeUndefined();
    expect(read?.positions[0]?.monthlyRun).toBeUndefined();
  });

  it('carries a race’s prizes, and refuses a race without any', () => {
    const race = {
      ...position().items[0]!,
      source: 'SALES_RACE' as const,
      evaluatorKind: 'AUTO' as const,
      evaluatorUserId: null,
      prizes: ['300.00', '100.00'],
    };
    const file = positionKpiFile([position({ items: [race] })], new Map());
    const read = readPositionKpiFile(JSON.stringify(file));
    expect(read?.positions[0]?.items[0]?.prizes).toEqual(['300.00', '100.00']);
    expect(importedItems(read!.positions[0]!, position(), PEOPLE).items[0]?.prizes).toEqual([
      '300.00',
      '100.00',
    ]);
    const bare = positionKpiFile([position({ items: [{ ...race, prizes: [] }] })], new Map());
    expect(readPositionKpiFile(JSON.stringify(bare))).toBeNull();
  });

  it('carries what each void takes off, and reads a file from before it', () => {
    const voids = {
      ...position().items[0]!,
      source: 'TILL_VOIDS' as const,
      evaluatorKind: 'AUTO' as const,
      evaluatorUserId: null,
      unitCut: '50.00',
    };
    const file = positionKpiFile([position({ items: [voids] })], new Map());
    const read = readPositionKpiFile(JSON.stringify(file));
    expect(importedItems(read!.positions[0]!, position(), PEOPLE).items[0]?.unitCut).toBe('50.00');
    const { unitCut: _, ...old } = file.positions[0]!.items[0]!;
    const before = { ...file, positions: [{ ...file.positions[0]!, items: [old] }] };
    expect(readPositionKpiFile(JSON.stringify(before))?.positions[0]?.items[0]?.unitCut).toBeNull();
  });

  it('refuses anything else', () => {
    expect(readPositionKpiFile('not json')).toBeNull();
    expect(readPositionKpiFile('{"kind":"other"}')).toBeNull();
  });

  it('keeps the key of an item the position has, and names an evaluator it cannot find', () => {
    const file = positionKpiFile([position()], new Map([[9, 'Дорж Бат']]));
    const from = file.positions[0]!;
    expect(importedItems(from, position(), PEOPLE)).toEqual({
      items: [
        expect.objectContaining({ key: 'k1', evaluatorKind: 'USER', evaluatorUserId: 9, sort: 1 }),
      ],
      unknown: [],
    });
    const elsewhere = importedItems(from, position({ items: [] }), []);
    expect(elsewhere.unknown).toEqual(['Дорж Бат']);
    expect(elsewhere.items[0]).not.toHaveProperty('key');
    expect(elsewhere.items[0]).toMatchObject({ evaluatorKind: 'MANAGER', evaluatorUserId: null });
  });

  it('finds a position by its name whatever the letters’ size', () => {
    expect(positionNamed([position()], ' худалдагч ')?.positionId).toBe(4);
    expect(positionNamed([position()], 'Касс')).toBeNull();
  });
});
