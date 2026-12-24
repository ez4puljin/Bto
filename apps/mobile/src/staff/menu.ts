import {
  isRep,
  mayCheckEquipment,
  mayConvert,
  mayCountStockProblems,
  mayRecordFacility,
  mayTakeCleaningPhotos,
  mayTakeShelfPhotos,
  mayLoad,
  mayMoveStages,
  mayPick,
  mayPrintLabels,
  mayRegisterProducts,
  mayRequestTransfers,
  maySeeAllStock,
  mayCheckTransfers,
  mayStoreReceive,
  mayCustomerReturn,
  maySupplierReturn,
  mayReviewVoids,
  mayShowApprovalCode,
  mayDecideForTeam,
} from '../state/phase';
import type { Me } from '../api/session';
import { mayRateEveryone } from '../payroll/logic';

// «Цэс» of the staff app (ADR-0174): every screen the app has, by the person's rights, and the
// favourites picked from them. Pure, so the rights are tested without a phone.

export type MenuKey =
  | 'rep'
  | 'visits'
  | 'picking'
  | 'loading'
  | 'board'
  | 'transfers'
  | 'moves'
  | 'transferChecks'
  | 'receivings'
  | 'supplierReturns'
  | 'customerReturns'
  | 'conversions'
  | 'expiry'
  | 'counts'
  | 'stockProblems'
  | 'facilityChecks'
  | 'cleaningPhotos'
  | 'approvalCode'
  | 'voidReviews'
  | 'handover'
  | 'kpiRatings'
  | 'salesProgress'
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

export type MenuGroupKey = 'work' | 'attendance' | 'community' | 'me';

export interface MenuItem {
  key: MenuKey;
  href: string;
}

export interface MenuGroup {
  key: MenuGroupKey;
  items: MenuItem[];
}

type Rights = Pick<Me, 'permissions'>;

/**
 * The groups with what this person may open, in the order «Цэс» draws them; an empty one is gone.
 * `kpiEvaluator`: a KPI item names this person (ADR-0385), and `salesPlan`: a till's sales plan
 * concerns them (ADR-0394); no right says either, the server does.
 */
export function menuOf(me: Rights, { kpiEvaluator = false, salesPlan = false } = {}): MenuGroup[] {
  const rep = isRep(me);
  const groups: MenuGroup[] = [
    {
      key: 'work',
      items: [
        ...(rep ? [{ key: 'rep' as const, href: '/rep' }] : []),
        ...(rep ? [{ key: 'visits' as const, href: '/visits' }] : []),
        ...(mayPick(me) ? [{ key: 'picking' as const, href: '/picking' }] : []),
        ...(mayLoad(me) ? [{ key: 'loading' as const, href: '/loading' }] : []),
        // «Захиалгын шат» (owner 2026-12-10): a board's card one stage on, as on the web board.
        ...(mayMoveStages(me) ? [{ key: 'board' as const, href: '/board' }] : []),
        ...(mayRequestTransfers(me) ? [{ key: 'transfers' as const, href: '/transfers' }] : []),
        // «Хөдөлгөөн батлах» (ADR-0371): a move's quantities confirmed by each side's location.
        ...(mayRequestTransfers(me) ? [{ key: 'moves' as const, href: '/moves' }] : []),
        // «Хөдөлгөөн тулгах» (ADR-0375): the hall checks a transfer order's goods by scan.
        ...(mayCheckTransfers(me)
          ? [{ key: 'transferChecks' as const, href: '/transfer-checks' }]
          : []),
        // «Бараа хүлээн авалт» (ADR-0272): the supermarket's delivery notes and their review.
        ...(mayStoreReceive(me) ? [{ key: 'receivings' as const, href: '/receivings' }] : []),
        // «Нийлүүлэгчийн буцаалт» (ADR-0328): goods back to a supplier from one's own location.
        ...(maySupplierReturn(me)
          ? [{ key: 'supplierReturns' as const, href: '/supplier-returns' }]
          : []),
        // «Агуулахын буцаалт» (ADR-0351): a wholesale customer's goods back against their sale.
        ...(mayCustomerReturn(me)
          ? [{ key: 'customerReturns' as const, href: '/customer-returns' }]
          : []),
        // «Хөрвүүлэлт» (ADR-0309): the hall's orders to the warehouse and what they became.
        ...(mayConvert(me) ? [{ key: 'conversions' as const, href: '/conversions' }] : []),
        { key: 'expiry', href: '/expiry' },
        { key: 'counts', href: '/counts' },
        // «Асуудалтай бараа» (ADR-0230): the product specialist's morning sheet.
        ...(mayCountStockProblems(me)
          ? [{ key: 'stockProblems' as const, href: '/stock-problems' }]
          : []),
        // «Орчны хяналт» (ADR-0271): the floor organiser's day sheet, the cleaner's photos.
        ...(mayRecordFacility(me) ? [{ key: 'facilityChecks' as const, href: '/facility' }] : []),
        ...(mayTakeCleaningPhotos(me) || mayRecordFacility(me)
          ? [{ key: 'cleaningPhotos' as const, href: '/cleaning' }]
          : []),
        // ADR-0270: the floor organizer's code and the camera operator's list of corrections.
        ...(mayShowApprovalCode(me)
          ? [{ key: 'approvalCode' as const, href: '/approval-code' }]
          : []),
        ...(mayReviewVoids(me) ? [{ key: 'voidReviews' as const, href: '/void-reviews' }] : []),
        // «Ээлжийн үнэлгээ» (ADR-0273): the organiser's 16:00 review; the seller's counter photos.
        ...(mayRecordFacility(me) ? [{ key: 'handover' as const, href: '/handover' }] : []),
        // «KPI-ийн үнэлгээ» (ADR-0385): whoever rates someone's KPI items, and HR everyone's.
        ...(kpiEvaluator || mayRateEveryone(me)
          ? [{ key: 'kpiRatings' as const, href: '/ratings' }]
          : []),
        // «Борлуулалтын биелэлт» (ADR-0394): whoever a till's sales plan concerns.
        ...(salesPlan ? [{ key: 'salesProgress' as const, href: '/sales-progress' }] : []),
        ...(mayTakeShelfPhotos(me) ? [{ key: 'shelfPhotos' as const, href: '/shelf' }] : []),
        // «Төхөөрөмжийн шалгалт» (ADR-0393): the camera operator fills the week's sheet, the
        // organiser confirms them.
        ...(mayRecordFacility(me)
          ? [{ key: 'equipmentCheck' as const, href: '/equipment' }]
          : mayCheckEquipment(me)
            ? [{ key: 'equipmentCheck' as const, href: '/equipment/mine' }]
            : []),
        // «Үнийн шошго»: the store seller's, who prints the labels of their till's products; every
        // holder of the label right too (owner 2026-12-12).
        ...(mayRequestTransfers(me) || mayPrintLabels(me)
          ? [{ key: 'labels' as const, href: '/labels' }]
          : []),
        // «Үлдэгдэл» (owner 2026-12-10): the store seller's own location, its stock and movements;
        // every warehouse and hall for the warehouse lead (owner 2026-12-23).
        ...(mayRequestTransfers(me) || maySeeAllStock(me)
          ? [{ key: 'stock' as const, href: '/stock' }]
          : []),
        ...(mayRegisterProducts(me) ? [{ key: 'productNew' as const, href: '/products/new' }] : []),
      ],
    },
    {
      key: 'attendance',
      items: [
        { key: 'attendance', href: '/attendance' },
        // «Миний ээлж» (ADR-0391): the shifts typed for the person, and swapping them.
        { key: 'roster', href: '/attendance/roster' },
        // «Хүсэлт шийдэх»: the requests and swaps of the people one leads.
        ...(mayDecideForTeam(me)
          ? [{ key: 'teamRequests' as const, href: '/attendance/team' }]
          : []),
        { key: 'attendanceRequests', href: '/attendance/requests' },
        { key: 'attendanceHistory', href: '/attendance/history' },
        // «Миний цалин» (ADR-0235): every staff member's own approved payslips.
        { key: 'payroll', href: '/payroll' },
      ],
    },
    {
      key: 'community',
      items: [
        { key: 'community', href: '/community' },
        { key: 'notices', href: '/community/messages?kind=NOTICE' },
        { key: 'news', href: '/community/messages?kind=NEWS' },
        { key: 'polls', href: '/community/polls' },
        { key: 'calendar', href: '/community/calendar' },
        { key: 'thanks', href: '/community/thanks' },
        { key: 'feedback', href: '/community/feedback' },
        { key: 'location', href: '/community/location' },
        { key: 'myDetails', href: '/community/profile' },
      ],
    },
    {
      key: 'me',
      items: [
        ...(rep
          ? [
              { key: 'repNotifications' as const, href: '/notifications' },
              { key: 'repSettings' as const, href: '/settings' },
            ]
          : []),
        { key: 'profile', href: rep ? '/profile' : '/me' },
      ],
    },
  ];
  return groups.filter((group) => group.items.length > 0);
}

/** Before the person has chosen any: their work first, then the company's side. */
const FIRST_FAVOURITES: readonly MenuKey[] = [
  'teamRequests',
  'facilityChecks',
  'cleaningPhotos',
  'handover',
  'kpiRatings',
  'salesProgress',
  'shelfPhotos',
  'equipmentCheck',
  'rep',
  'visits',
  'picking',
  'loading',
  'transfers',
  'moves',
  'transferChecks',
  'receivings',
  'community',
];

/**
 * The favourites to draw: what the person chose, in that order, without what they may no longer
 * open; nothing stored yet (`null`) gives their work and «Хамт олон».
 */
export function favouritesOf(stored: unknown, groups: readonly MenuGroup[]): MenuItem[] {
  const items = groups.flatMap((group) => group.items);
  const keys = Array.isArray(stored) ? (stored as unknown[]) : FIRST_FAVOURITES;
  return [...new Set(keys)].flatMap((key) => items.filter((item) => item.key === key));
}

/** The chosen list with `key` added at the end or taken out. */
export function toggledFavourites(current: readonly MenuKey[], key: MenuKey): MenuKey[] {
  return current.includes(key) ? current.filter((one) => one !== key) : [...current, key];
}

/** The quick-access strip on «Цэс»: the favourites, none while a search text is present. */
export function quickStripOf(favourites: readonly MenuItem[], search: string): MenuItem[] {
  return search.trim() === '' ? [...favourites] : [];
}
