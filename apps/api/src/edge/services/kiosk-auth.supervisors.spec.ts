import { KioskAuthService } from './kiosk-auth.service';
import type { SnapshotStore } from './snapshot.store';

/** Owner 2026-12-14: a senior cashier by the «Ахлах касс» tick approves returns with their PIN too. */
const cashier = (userId: number, extra: Record<string, unknown>) => ({
  userId,
  fullName: `Кассчин ${userId}`,
  status: 'ACTIVE',
  pinHash: 'hash',
  supervisor: false,
  tillIds: [] as number[],
  ...extra,
});

function service() {
  const cashiers = new Map(
    [
      cashier(1, { fullName: 'Админ', supervisor: true }),
      cashier(25, { fullName: 'Б ахлах', supervisor: true, approvalCodes: true, tillIds: [1] }),
      cashier(40, { fullName: 'В ахлах', approvalCodes: true, tillIds: [1] }),
      cashier(56, { fullName: 'Г ахлах', approvalCodes: true, tillIds: [2] }),
      cashier(11, { fullName: 'Д кассчин', tillIds: [1] }),
      cashier(12, { fullName: 'Е ахлах', approvalCodes: true, status: 'INACTIVE' }),
    ].map((entry) => [entry.userId, entry]),
  );
  const tills = new Map([
    ['К1', { id: 1, code: 'К1', supervisorUserIds: [] }],
    ['К2', { id: 2, code: 'К2', supervisorUserIds: [] }],
  ]);
  const store = { get: () => ({ cashiers, tills }) } as unknown as SnapshotStore;
  const never = {} as never;
  return new KioskAuthService(never, never, store, never, never, never);
}

describe('KioskAuthService.supervisors', () => {
  it('lists the ticked senior cashiers of this till beside the supervisors', () => {
    expect(
      service()
        .supervisors('К1')
        .map((entry) => entry.userId),
    ).toEqual([1, 25, 40]);
  });

  it('keeps a senior cashier of another till off the list', () => {
    expect(
      service()
        .supervisors('К2')
        .map((entry) => entry.userId),
    ).toEqual([1, 56]);
  });
});
