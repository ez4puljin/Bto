import { describe, expect, it } from 'vitest';
import { effectiveTillSettings, tillPaymentTypes, tillSnapshotOverrides } from './till-settings';

const store = {
  handoverMoneyAccountId: 5,
  returnWindowDays: 14,
  snapshotIntervalSec: 60,
  supervisorRequired: true,
  receiptTitle: 'Store',
  receiptFooter: null,
  ebarimtDistrictCode: '0101',
  ebarimtClassificationCode: null,
};

describe('effectiveTillSettings', () => {
  it('inherits every value the till leaves null or absent', () => {
    expect(effectiveTillSettings(store, null)).toEqual(store);
    expect(effectiveTillSettings(store, { returnWindowDays: null })).toEqual(store);
  });

  it('takes the till value where it is set, false and zero included', () => {
    const out = effectiveTillSettings(store, {
      returnWindowDays: 0,
      supervisorRequired: false,
      receiptFooter: 'Bye',
      handoverMoneyAccountId: 9,
    });
    expect(out).toEqual({
      ...store,
      returnWindowDays: 0,
      supervisorRequired: false,
      receiptFooter: 'Bye',
      handoverMoneyAccountId: 9,
    });
  });
});

describe('tillSnapshotOverrides', () => {
  it('carries only the set keys and never the hand-over box', () => {
    expect(
      tillSnapshotOverrides({
        handoverMoneyAccountId: 3,
        supervisorRequired: false,
        receiptTitle: null,
      }),
    ).toEqual({ supervisorRequired: false });
    expect(Object.keys(tillSnapshotOverrides({}))).toEqual([]);
  });
});

describe('tillPaymentTypes', () => {
  const types = [{ id: 1 }, { id: 2 }, { id: 3 }];
  it('offers every type without a list', () => {
    expect(tillPaymentTypes(types, undefined)).toEqual(types);
    expect(tillPaymentTypes(types, [])).toEqual(types);
  });
  it('keeps the store order of the listed types', () => {
    expect(tillPaymentTypes(types, [3, 1])).toEqual([{ id: 1 }, { id: 3 }]);
  });
  it('falls back to every type when nothing listed is left', () => {
    expect(tillPaymentTypes(types, [9])).toEqual(types);
  });
});
