import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import {
  ArrowLeftRight,
  Shuffle,
  ScanBarcode,
  Boxes,
  Bell,
  CalendarCheck,
  CalendarClock,
  CalendarDays,
  CalendarRange,
  ChartColumn,
  ClipboardCheck,
  ClipboardList,
  ClipboardPen,
  Sparkles,
  Star,
  Thermometer,
  HeartHandshake,
  History,
  IdCard,
  type LucideIcon,
  MapPin,
  MessageSquareText,
  Newspaper,
  PackageCheck,
  PackagePlus,
  PackageSearch,
  Repeat,
  Send,
  Tag,
  MapPinned,
  Truck,
  Undo2,
  ShoppingBag,
  Store,
  UserCheck,
  UserRound,
  WalletCards,
  UsersRound,
  Vote,
  Megaphone,
  SquareKanban,
  ShieldCheck,
  Video,
  Wrench,
} from 'lucide-react-native';
import { useCallback, useMemo } from 'react';
import { feedCount, useFeed, useToday } from '../api/community';
import { useFacilityStatus } from '../api/facility';
import { useNotificationSummary } from '../api/notifications';
import { readJson, userKey, writeJson } from '../device/storage';
import { useTeamStatus } from '../api/roster';
import { useStoreReceivingCounts } from '../api/store-receivings';
import { useRatingsStatus } from '../payroll/ratings-api';
import { useProgressStatus } from '../progress/api';
import {
  isRep,
  mayCheckEquipment,
  mayRecordFacility,
  mayStoreReceive,
  mayTakeCleaningPhotos,
  mayTakeShelfPhotos,
} from '../state/phase';
import { useSignedIn } from '../state/session';
import { colors } from '../theme/tokens';
import {
  favouritesOf,
  type MenuGroup,
  type MenuItem,
  type MenuKey,
  menuOf,
  toggledFavourites,
} from './menu';

/** Each menu row's icon and its tile's colour. */
export const MENU_LOOK: Record<MenuKey, { Icon: LucideIcon; color: string }> = {
  rep: { Icon: ShoppingBag, color: colors.tint.blue },
  picking: { Icon: PackageCheck, color: colors.tint.orange },
  loading: { Icon: Truck, color: colors.tint.brown },
  board: { Icon: SquareKanban, color: colors.tint.indigo },
  visits: { Icon: MapPinned, color: colors.tint.green },
  transfers: { Icon: ArrowLeftRight, color: colors.tint.teal },
  moves: { Icon: Shuffle, color: colors.tint.orange },
  transferChecks: { Icon: ScanBarcode, color: colors.tint.green },
  receivings: { Icon: PackageSearch, color: colors.tint.green },
  supplierReturns: { Icon: Undo2, color: colors.tint.orange },
  customerReturns: { Icon: PackagePlus, color: colors.tint.teal },
  conversions: { Icon: Repeat, color: colors.tint.indigo },
  expiry: { Icon: CalendarClock, color: colors.tint.red },
  counts: { Icon: ClipboardList, color: colors.tint.purple },
  stockProblems: { Icon: ClipboardList, color: colors.tint.red },
  facilityChecks: { Icon: Thermometer, color: colors.tint.cyan },
  cleaningPhotos: { Icon: Sparkles, color: colors.tint.teal },
  approvalCode: { Icon: ShieldCheck, color: colors.tint.indigo },
  voidReviews: { Icon: Video, color: colors.tint.purple },
  handover: { Icon: ClipboardCheck, color: colors.tint.purple },
  kpiRatings: { Icon: Star, color: colors.tint.orange },
  salesProgress: { Icon: ChartColumn, color: colors.tint.blue },
  shelfPhotos: { Icon: Store, color: colors.tint.green },
  equipmentCheck: { Icon: Wrench, color: colors.tint.brown },
  labels: { Icon: Tag, color: colors.tint.orange },
  stock: { Icon: Boxes, color: colors.tint.blue },
  productNew: { Icon: PackagePlus, color: colors.tint.blue },
  attendance: { Icon: CalendarCheck, color: colors.tint.green },
  attendanceRequests: { Icon: ClipboardPen, color: colors.tint.orange },
  roster: { Icon: CalendarRange, color: colors.tint.indigo },
  teamRequests: { Icon: UserCheck, color: colors.tint.orange },
  attendanceHistory: { Icon: History, color: colors.tint.blue },
  payroll: { Icon: WalletCards, color: colors.tint.teal },
  community: { Icon: UsersRound, color: colors.tint.indigo },
  notices: { Icon: Megaphone, color: colors.tint.red },
  news: { Icon: Newspaper, color: colors.tint.blue },
  polls: { Icon: Vote, color: colors.tint.indigo },
  calendar: { Icon: CalendarDays, color: colors.tint.orange },
  thanks: { Icon: HeartHandshake, color: colors.tint.pink },
  feedback: { Icon: MessageSquareText, color: colors.tint.teal },
  location: { Icon: MapPin, color: colors.tint.green },
  myDetails: { Icon: IdCard, color: colors.tint.gray },
  repNotifications: { Icon: Bell, color: colors.tint.red },
  repSettings: { Icon: Send, color: colors.tint.orange },
  profile: { Icon: UserRound, color: colors.tint.gray },
};

/**
 * «Цэс хайх»: the groups with only the rows whose name holds what was typed, on the phone alone
 * (no letter case, an empty search keeps everything); a group left without rows is gone.
 */
export function searchedMenu(
  groups: readonly MenuGroup[],
  labelOf: (key: MenuKey) => string,
  search: string,
): MenuGroup[] {
  const wanted = search.trim().toLocaleLowerCase();
  if (wanted === '') return [...groups];
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => labelOf(item.key).toLocaleLowerCase().includes(wanted)),
    }))
    .filter((group) => group.items.length > 0);
}

/** The person's menu, the unread counts on its rows, and opening a row. */
export function useStaffMenu(): {
  groups: MenuGroup[];
  countOf: (key: MenuKey) => number;
  open: (item: MenuItem) => void;
} {
  const router = useRouter();
  const { me } = useSignedIn();
  const today = useToday();
  const feed = useFeed().data;
  const unread = useNotificationSummary(isRep(me)).data?.unread ?? 0;
  // The organizer's notes waiting for review, the seller's returned ones (ADR-0272).
  const receivings = useStoreReceivingCounts(mayStoreReceive(me)).data;
  const ratings = useRatingsStatus().data;
  const kpiEvaluator = ratings?.evaluator ?? false;
  const salesPlan = useProgressStatus().data?.concerned ?? false;
  const groups = useMemo(
    () => menuOf(me, { kpiEvaluator, salesPlan }),
    [me, kpiEvaluator, salesPlan],
  );
  // «Орчны хяналт» (ADR-0271): what is left of today's sheet keeps its count on the menu and home.
  const facility = useFacilityStatus(
    mayRecordFacility(me) ||
      mayTakeCleaningPhotos(me) ||
      mayTakeShelfPhotos(me) ||
      mayCheckEquipment(me),
  ).data;
  // The swaps a colleague asked of this person, and what the people they lead wait for (ADR-0391).
  const team = useTeamStatus().data;
  const countOf = useCallback(
    (key: MenuKey): number => {
      switch (key) {
        case 'community':
          return feedCount(feed);
        case 'notices':
          return feed?.unreadNotices ?? 0;
        case 'news':
          return feed?.unreadNews ?? 0;
        case 'polls':
          return feed?.openPolls ?? 0;
        case 'repNotifications':
          return unread;
        case 'receivings':
          return (receivings?.submitted ?? 0) + (receivings?.returned ?? 0);
        case 'facilityChecks':
          return facility?.missingReadings ?? 0;
        case 'cleaningPhotos':
          // The organiser's photos to rate; the cleaner's tasks still without a photo.
          return mayRecordFacility(me)
            ? (facility?.unratedPhotos ?? 0)
            : (facility?.tasksWithoutPhoto ?? 0);
        case 'handover':
          return facility?.handoverDue ? facility.sellersNotReviewed : 0;
        case 'kpiRatings':
          return ratings?.pending ?? 0;
        case 'roster':
          return team?.swapsToAnswer ?? 0;
        case 'teamRequests':
          return (team?.pendingRequests ?? 0) + (team?.swapsToDecide ?? 0);
        case 'shelfPhotos':
          return facility?.shelfDue ? 1 : 0;
        case 'equipmentCheck':
          return (facility?.equipmentToDecide ?? 0) + (facility?.equipmentDue ? 1 : 0);
        default:
          return 0;
      }
    },
    [feed, unread, receivings, facility, ratings, team, me],
  );
  const open = useCallback(
    (item: MenuItem) => {
      // The attendance's pages count their days from the server's today.
      const dated =
        item.key === 'attendanceRequests' ||
        item.key === 'attendanceHistory' ||
        item.key === 'roster';
      router.push(dated ? `${item.href}?today=${today}` : item.href);
    },
    [router, today],
  );
  return { groups, countOf, open };
}

/**
 * The favourites are this person's on this phone (ADR-0174 #3). Held in the query cache, so «Нүүр»
 * and «Цэс», both open behind the tabs, change together.
 */
export function useFavourites(groups: readonly MenuGroup[]): {
  favourites: MenuItem[];
  isFavourite: (key: MenuKey) => boolean;
  toggle: (key: MenuKey) => void;
} {
  const { me, server } = useSignedIn();
  const queryClient = useQueryClient();
  const storageKey = userKey('favourites', server, me.id);
  const queryKey = useMemo(() => ['staff', 'favourites', storageKey], [storageKey]);
  const stored = useQuery({
    queryKey,
    queryFn: () => readJson(storageKey),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  }).data;
  const favourites = useMemo(() => favouritesOf(stored ?? null, groups), [stored, groups]);
  const isFavourite = useCallback(
    (key: MenuKey) => favourites.some((item) => item.key === key),
    [favourites],
  );
  const toggle = useCallback(
    (key: MenuKey) => {
      const next = toggledFavourites(
        favourites.map((item) => item.key),
        key,
      );
      queryClient.setQueryData(queryKey, next);
      void writeJson(storageKey, next);
    },
    [favourites, queryClient, queryKey, storageKey],
  );
  return { favourites, isFavourite, toggle };
}
