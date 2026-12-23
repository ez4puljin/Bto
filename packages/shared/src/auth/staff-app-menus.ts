import type { Permission } from './index';

/**
 * The staff app's menus that a right opens (ADR-0174, ADR-0278): what «Апп → Ажилтны аппын цэс»
 * shows per person and the only rights it may add to one person on top of their position. The
 * phone draws its «Цэс» from the same rights (`apps/mobile/src/staff/menu.ts`); a menu without a
 * right here is everyone's.
 */
export type StaffAppMenuKey =
  | 'rep'
  | 'visits'
  | 'picking'
  | 'loading'
  | 'transfers'
  | 'transferChecks'
  | 'receivings'
  | 'expiry'
  | 'counts'
  | 'stockProblems'
  | 'facilityChecks'
  | 'cleaningPhotos'
  | 'approvalCode'
  | 'voidReviews'
  | 'handover'
  | 'shelfPhotos'
  | 'equipmentCheck'
  | 'labels'
  | 'stock'
  | 'productNew'
  | 'attendance'
  | 'attendanceRequests'
  | 'attendanceHistory'
  | 'roster'
  | 'teamRequests'
  | 'payroll'
  | 'community'
  | 'notices'
  | 'news'
  | 'polls'
  | 'calendar'
  | 'thanks'
  | 'feedback'
  | 'location'
  | 'myDetails'
  | 'repNotifications'
  | 'repSettings'
  | 'profile';

export interface StaffAppMenuRight {
  permission: Permission;
  menus: readonly StaffAppMenuKey[];
}

/** A right and the menus it opens on the phone, in the order the phone's «Ажил» draws them. */
export const STAFF_APP_MENU_RIGHTS: readonly StaffAppMenuRight[] = [
  { permission: 'sales.orders.rep', menus: ['rep', 'visits', 'repNotifications', 'repSettings'] },
  { permission: 'sales.orders.pick', menus: ['picking'] },
  { permission: 'sales.orders.load', menus: ['loading'] },
  { permission: 'inventory.transfers.manage', menus: ['transfers', 'labels', 'stock'] },
  // «Үлдэгдэл» over every warehouse and hall (owner 2026-12-23).
  { permission: 'inventory.stock.all', menus: ['stock'] },
  // «Хөдөлгөөн тулгах» (ADR-0375).
  { permission: 'sales.transfers.check', menus: ['transferChecks'] },
  { permission: 'inventory.store_receivings.manage', menus: ['receivings'] },
  { permission: 'inventory.store_receivings.approve', menus: ['receivings'] },
  { permission: 'problems.count', menus: ['stockProblems'] },
  {
    permission: 'facility.checks.record',
    menus: ['facilityChecks', 'cleaningPhotos', 'handover', 'equipmentCheck'],
  },
  { permission: 'facility.photos.take', menus: ['cleaningPhotos'] },
  { permission: 'pos.approval.codes', menus: ['approvalCode'] },
  { permission: 'pos.voids.review', menus: ['voidReviews'] },
  { permission: 'facility.shelf.photos', menus: ['shelfPhotos'] },
  { permission: 'facility.equipment.check', menus: ['equipmentCheck'] },
  { permission: 'catalog.products.register', menus: ['productNew'] },
  // Price labels at every till's prices (owner 2026-12-12).
  { permission: 'pricing.labels.print', menus: ['labels'] },
  // The requests and shift swaps of the people one leads (ADR-0391).
  { permission: 'hr.team.manage', menus: ['teamRequests'] },
];

/** The menus every staff member sees whatever their position. */
export const STAFF_APP_COMMON_MENUS: readonly StaffAppMenuKey[] = [
  'expiry',
  'counts',
  'attendance',
  'attendanceRequests',
  'attendanceHistory',
  'roster',
  'payroll',
  'community',
  'notices',
  'news',
  'polls',
  'calendar',
  'thanks',
  'feedback',
  'location',
  'myDetails',
  'profile',
];

/** The rights «Ажилтны аппын цэс» may add to one person. */
export const STAFF_APP_MENU_PERMISSIONS: readonly Permission[] = [
  ...new Set(STAFF_APP_MENU_RIGHTS.map((right) => right.permission)),
];

export function isStaffAppMenuPermission(value: unknown): value is Permission {
  return (
    typeof value === 'string' && (STAFF_APP_MENU_PERMISSIONS as readonly string[]).includes(value)
  );
}

/** The right-bound menus these rights open, each once, in the catalogue's order. */
export function staffAppMenusOf(rights: Iterable<string>): StaffAppMenuKey[] {
  const held = new Set(rights);
  return [
    ...new Set(
      STAFF_APP_MENU_RIGHTS.filter((right) => held.has(right.permission)).flatMap(
        (right) => right.menus,
      ),
    ),
  ];
}
