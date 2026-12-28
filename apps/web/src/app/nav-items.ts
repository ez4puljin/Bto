import type mn from '@tugeel/shared/i18n/mn.json';
import type { Permission } from '@tugeel/shared/auth';
import type { ComponentType } from 'react';
import { ChatNavBadge } from '@/features/chat/nav-badge';
import { FacebookNavBadge } from '@/features/facebook/nav-badge';
import { ReorderNavBadge } from '@/features/procurement/reorder-alerts';
import { BINS_SOON } from '@/lib/features';
import {
  Activity,
  ArrowLeftRight,
  ArrowRightLeft,
  Shuffle,
  BadgePercent,
  BellRing,
  BookOpenText,
  BookUser,
  Boxes,
  Briefcase,
  BriefcaseBusiness,
  Building2,
  Calculator,
  CalendarCheck,
  CalendarClock,
  CalendarCog,
  CalendarDays,
  CalendarRange,
  CalendarX2,
  ChartBar,
  ChartPie,
  ChartColumnBig,
  ClipboardCheck,
  ClipboardList,
  ClipboardPen,
  Coins,
  Factory,
  FileChartColumn,
  FileSpreadsheet,
  FileStack,
  FileText,
  FolderTree,
  Gauge,
  GitCompareArrows,
  HandCoins,
  HardDrive,
  History,
  Hourglass,
  House,
  IdCard,
  ImagePlus,
  Inbox,
  KeyRound,
  Landmark,
  LayoutDashboard,
  LayoutGrid,
  LifeBuoy,
  ListChecks,
  ListTree,
  LocateFixed,
  Map,
  MapPinned,
  Megaphone,
  MessageSquareText,
  MessageCircleMore,
  MessagesSquare,
  MousePointerClick,
  Move,
  Network,
  Newspaper,
  Package,
  PackageCheck,
  PackageMinus,
  PackageOpen,
  PackagePlus,
  Archive,
  PackageSearch,
  PackageX,
  Palette,
  Percent,
  Phone,
  PhoneCall,
  Printer,
  Radar,
  ReceiptText,
  Repeat,
  Ruler,
  Scale,
  ScanFace,
  ScanBarcode,
  ScanSearch,
  ScrollText,
  Settings,
  Shapes,
  ShieldCheck,
  ShoppingBag,
  ShoppingBasket,
  ShoppingCart,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  SprayCan,
  SquareKanban,
  Store,
  TabletSmartphone,
  Tag,
  Tags,
  Target,
  TicketPercent,
  Timer,
  TrendingUp,
  Truck,
  TriangleAlert,
  type LucideIcon,
  Undo2,
  UserCheck,
  Users,
  Vote,
  Wallet,
  WalletCards,
  Warehouse,
  Wrench,
  Weight,
  DoorOpen,
} from 'lucide-react';

type NavKey =
  | `nav.${Exclude<keyof (typeof mn)['nav'], 'groups' | 'modules' | 'menu' | 'account'>}`
  | `payroll.web.nav.${Exclude<keyof (typeof mn)['payroll']['web']['nav'], 'group'>}`;
type NavGroupKey = `nav.groups.${keyof (typeof mn)['nav']['groups']}` | 'payroll.web.nav.group';
type QuickActionKey = `home.actions.${keyof (typeof mn)['home']['actions']}`;
type AttentionLabel = `home.attention.${keyof (typeof mn)['home']['attention']}`;

export interface NavItem {
  to: string;
  label: NavKey;
  icon: LucideIcon;
  /** Shown to holders of the permission, or of any one of several. */
  permission?: Permission | readonly Permission[];
  /** Other paths whose pages belong to this entry (the breadcrumb, the recent pages). */
  also?: readonly string[];
  /** Shown in development builds only (the supermarket's test till, ADR-0063 #8). */
  devOnly?: boolean;
  /** A small component drawn at the end of the entry (the chat's waiting count). */
  badge?: ComponentType;
  /**
   * On hold (the shelves, owner 2026-12-10): listed under «Тун удахгүй», open to the admin only;
   * everyone else sees it greyed and cannot open it, by the menu or by its address.
   */
  soon?: boolean;
  /** Set by `visibleNav` on a `soon` entry for a user who is not the admin: drawn greyed, no link. */
  locked?: boolean;
}

export interface NavGroup {
  label: NavGroupKey;
  items: readonly NavItem[];
}

/**
 * Sidebar menu, one group per area (ADR-0042: every entry has an icon), in the order of a wholesale
 * office's day (ADR-0066): sales, the warehouse, the catalogue, prices, segments, partners, finance,
 * the supermarket, the apps, the assistant, the system. An entry with a permission
 * is shown only to users who hold it (ADR-0027); a group without visible entries is hidden. Catalog
 * pages and suppliers are readable by every user; customers only by the office, accountants and
 * admins. The one staff list («Ажилтны бүртгэл», ADR-0145) sits under «Хүний нөөц»: a new rep,
 * store seller or keeper is registered there, and the roles stay under «Систем».
 * Branches and warehouses are readable by every user too (other pages list them), but only
 * people who manage them need the menu entry. Stock, its history, the low-stock list and receipts
 * are read by every user (without costs); transfers, goods issues, moves, adjustments, stocktakes
 * and shelves only by the people who make them (every user may still open a transfer or a stocktake by its link).
 * Price profiles, discount programs and the price calculator are read by every user;
 * pricing.manage changes the profiles and the programs (ADR-0041, ADR-0048). The products waiting
 * for their prices are the price clerk's list (pricing.prices.manage, ADR-0044). The AI assistant and its saved reports need ai.ask
 * (ADR-0045).
 */
export const NAV_GROUPS: readonly NavGroup[] = [
  {
    label: 'nav.groups.sales',
    items: [
      {
        to: '/sales/boards',
        label: 'nav.salesWarehouse',
        icon: SquareKanban,
        permission: 'sales.orders.read',
        also: ['/sales/orders'],
      },
      {
        // The stores' conversations of the customer app (ADR-0224); the badge counts the waiting ones.
        to: '/chat',
        label: 'nav.chat',
        icon: MessagesSquare,
        permission: ['chat.answer', 'chat.answer_own'],
        also: ['/chat/settings'],
        badge: ChatNavBadge,
      },
      {
        // The company's Facebook Page's Messenger (ADR-0272); the badge counts unread conversations.
        to: '/facebook',
        label: 'nav.facebook',
        icon: MessageCircleMore,
        permission: 'facebook.messages.answer',
        also: ['/facebook/settings'],
        badge: FacebookNavBadge,
      },
      {
        // The Page's own posts: counts, comments answered as the Page, sharing (ADR-0276).
        to: '/facebook/posts',
        label: 'nav.facebookPosts',
        icon: Newspaper,
        permission: 'facebook.posts.publish',
      },
      {
        to: '/sales/visits',
        label: 'nav.repVisits',
        icon: MapPinned,
        permission: 'sales.orders.read',
      },
      // ADR-0232: what the phone AI line answered, and the searches it found nothing for.
      {
        to: '/sales/phone-calls',
        label: 'nav.phoneCalls',
        icon: PhoneCall,
        permission: 'phone.calls.read',
      },
      {
        to: '/sales/document-templates',
        label: 'nav.salesDocumentTemplates',
        icon: FileText,
        permission: 'sales.boards.manage',
      },
      {
        // erxes's new deals as draft orders, and the ones that wait for a person (ADR-0218).
        to: '/sales/erxes',
        label: 'nav.salesErxes',
        icon: Inbox,
        permission: 'sales.orders.manage',
      },
    ],
  },
  {
    label: 'nav.groups.inventory',
    items: [
      { to: '/inventory/stock', label: 'nav.stock', icon: Boxes },
      {
        // ADR-0427: the wholesale sales against the days before, for the management.
        to: '/inventory/sales-progress',
        label: 'nav.warehouseProgress',
        icon: ChartColumnBig,
        permission: 'reports.view',
      },
      { to: '/inventory/receipts', label: 'nav.receipts', icon: PackagePlus },
      {
        // ADR-0421: goods taken onto a receipt before they came, confirmed or put off here.
        to: '/inventory/arrivals',
        label: 'nav.arrivals',
        icon: PackageCheck,
        permission: ['inventory.receipts.manage', 'inventory.costs.manage'],
      },
      {
        to: '/inventory/archive',
        label: 'nav.archive',
        // ADR-0362: what was deleted from the ledgers, and the place it is deleted for good.
        icon: Archive,
        // Each right shows its own kinds: the receipts, the money transactions.
        permission: ['inventory.receipts.manage', 'finance.payments.record', 'pos.sales.delete'],
      },
      {
        to: '/inventory/issues',
        label: 'nav.issues',
        // The accountant sends, the keeper confirms (ADR-0117): both see the list.
        icon: PackageOpen,
        permission: ['inventory.issues.manage', 'inventory.issues.confirm'],
      },
      {
        // Sellers and keepers put goods on a supplier return from their own location (ADR-0328).
        to: '/inventory/supplier-returns',
        label: 'nav.supplierReturns',
        icon: Undo2,
        permission: ['inventory.supplier_returns.enter', 'inventory.supplier_returns.approve'],
      },
      {
        // A wholesale customer's goods back against their sale (ADR-0351): the accountant records,
        // the keeper confirms. Nothing of a supplier return.
        to: '/inventory/customer-returns',
        label: 'nav.customerReturns',
        icon: PackagePlus,
        permission: ['inventory.customer_returns.enter', 'inventory.customer_returns.confirm'],
      },
      {
        // Goods already moved, confirmed by both sides before the stock moves (ADR-0371).
        to: '/inventory/location-moves',
        label: 'nav.locationMoves',
        icon: Shuffle,
        permission: 'inventory.transfers.manage',
      },
      {
        // Warehouse door locks that open for a confirmed movement document (ADR-0381).
        to: '/inventory/door-locks',
        label: 'nav.doorLocks',
        icon: DoorOpen,
        permission: 'inventory.setup.manage',
      },
      {
        to: '/inventory/transfers',
        label: 'nav.transfers',
        icon: ArrowLeftRight,
        permission: 'inventory.transfers.manage',
      },
      {
        // The hall checks a transfer order's goods by scan, the keeper confirms a difference (ADR-0375).
        to: '/inventory/transfer-checks',
        label: 'nav.transferChecks',
        icon: ScanBarcode,
        permission: ['sales.transfers.check', 'sales.orders.pick'],
      },
      {
        // A transfer order's moved quantities, corrected after the goods reached the hall (ADR-0314).
        to: '/inventory/transfer-corrections',
        label: 'nav.transferCorrections',
        icon: ArrowRightLeft,
        permission: 'sales.transfers.correct',
      },
      {
        to: '/inventory/counts',
        label: 'nav.stockCounts',
        icon: ListChecks,
        permission: 'inventory.stocktakes.manage',
      },
      {
        to: '/inventory/adjustments',
        label: 'nav.adjustments',
        icon: SlidersHorizontal,
        permission: 'inventory.adjustments.manage',
      },
      { to: '/inventory/low-stock', label: 'nav.lowStock', icon: PackageMinus },
      // What ran out where it had been in stock, and for how long (ADR-0334).
      { to: '/inventory/stock-outs', label: 'nav.stockOuts', icon: PackageX },
      // Open to everyone: the person at the shelf finds the goods (ADR-0172 #4).
      { to: '/inventory/expiry', label: 'nav.expiry', icon: CalendarX2 },
      {
        to: '/inventory/stock-problems',
        label: 'nav.stockProblems',
        icon: TriangleAlert,
        permission: 'problems.read',
      },
      { to: '/inventory/movements', label: 'nav.movements', icon: History },
      {
        // Erkhet's balances by location beside Bto's (ADR-0221): the people who count stock.
        to: '/inventory/erkhet-stock',
        label: 'nav.erkhetStock',
        icon: GitCompareArrows,
        permission: 'inventory.stocktakes.manage',
      },
    ],
  },
  {
    // The shelves are on hold (owner 2026-12-10): their pages wait here, open to the admin only.
    label: 'nav.groups.inventorySoon',
    items: [
      {
        to: '/inventory/stocktakes',
        label: 'nav.stocktakes',
        icon: ClipboardCheck,
        permission: 'inventory.stocktakes.manage',
        soon: true,
      },
      {
        to: '/inventory/moves',
        label: 'nav.binMoves',
        icon: Move,
        permission: 'inventory.moves.manage',
        soon: true,
      },
      {
        to: '/inventory/bins',
        label: 'nav.bins',
        icon: LayoutGrid,
        permission: 'inventory.setup.manage',
        soon: true,
      },
    ],
  },
  {
    // Ordering from suppliers (ADR-0115, slice 1): inside «Агуулах», where the goods arrive.
    label: 'nav.groups.procurement',
    items: [
      {
        to: '/procurement/orders',
        label: 'nav.purchaseOrders',
        icon: ClipboardList,
        permission: 'procurement.orders.read',
      },
      {
        to: '/procurement/trucks',
        label: 'nav.trucks',
        icon: Truck,
        permission: 'procurement.orders.read',
      },
      {
        // The buyer's all-day window over every location's stock (ADR-0257); the badge counts its
        // alerts (ADR-0260).
        to: '/procurement/reorder',
        label: 'nav.reorderControl',
        icon: Radar,
        permission: 'procurement.orders.read',
        badge: ReorderNavBadge,
      },
      {
        // The monthly purchase plan per supplier and its fulfilment (ADR-0259): money.
        to: '/procurement/plan',
        label: 'nav.purchasePlan',
        icon: Target,
        permission: 'procurement.prices.read',
      },
    ],
  },
  {
    label: 'nav.groups.catalog',
    items: [
      { to: '/catalog/products', label: 'nav.products', icon: Package },
      { to: '/catalog/categories', label: 'nav.categories', icon: FolderTree },
      { to: '/catalog/uoms', label: 'nav.uoms', icon: Ruler },
      { to: '/catalog/freight-classes', label: 'nav.freightClasses', icon: Weight },
      { to: '/catalog/scan', label: 'nav.scan', icon: ScanBarcode },
      {
        to: '/catalog/ebarimt',
        label: 'nav.ebarimt',
        icon: ReceiptText,
        permission: 'catalog.ebarimt.manage',
      },
    ],
  },
  {
    label: 'nav.groups.pricing',
    items: [
      {
        to: '/pricing/settings',
        label: 'nav.pricingSettings',
        icon: SlidersHorizontal,
        // Read-only profiles remain available to every employee in the shared settings hub.
        also: ['/pricing/profiles'],
      },
      {
        to: '/catalog/pending',
        label: 'nav.pendingProducts',
        icon: Hourglass,
        permission: 'pricing.prices.manage',
      },
      {
        // Receipt prices waiting for a person (ADR-0307).
        to: '/pricing/reviews',
        label: 'nav.priceReviews',
        icon: ScanSearch,
        permission: 'pricing.prices.manage',
      },
      {
        // The products whose price changed and their labels (ADR-0288).
        to: '/pricing/changes',
        label: 'nav.priceChanges',
        icon: History,
        permission: 'pricing.labels.followup',
      },
      { to: '/pricing/discounts', label: 'nav.discounts', icon: BadgePercent },
      { to: '/pricing/quote', label: 'nav.priceQuote', icon: Calculator },
    ],
  },
  {
    label: 'nav.groups.segments',
    items: [{ to: '/segments', label: 'nav.segments', icon: Shapes }],
  },
  {
    label: 'nav.groups.partners',
    items: [
      {
        to: '/partners/customers',
        label: 'nav.customers',
        icon: Store,
        permission: 'partners.customers.read',
      },
      {
        to: '/partners/customer-categories',
        label: 'nav.customerCategories',
        icon: Tags,
        permission: 'partners.customers.read',
      },
      { to: '/partners/suppliers', label: 'nav.suppliers', icon: Factory },
      { to: '/partners/supplier-categories', label: 'nav.supplierCategories', icon: Tags },
    ],
  },
  {
    // HR's first page and dashboard, the calendar (ADR-0146).
    label: 'nav.groups.hrMain',
    items: [
      {
        to: '/hr/home',
        label: 'nav.hrHome',
        icon: LayoutDashboard,
        permission: 'hr.attendance.view',
      },
      {
        to: '/hr/insights',
        label: 'nav.hrInsights',
        icon: ChartPie,
        permission: 'hr.attendance.view',
      },
      // No right: every staff member sees the calendar and ticks their work (ADR-0171 #9).
      { to: '/hr/calendar', label: 'nav.hrCalendar', icon: CalendarDays },
    ],
  },
  {
    // What reaches the staff app and what comes back from it (ADR-0146).
    label: 'nav.groups.hrCommunity',
    items: [
      {
        to: '/hr/notices',
        label: 'nav.hrNotices',
        icon: BellRing,
        permission: 'hr.attendance.view',
      },
      { to: '/hr/news', label: 'nav.hrNews', icon: Newspaper, permission: 'hr.attendance.view' },
      { to: '/hr/polls', label: 'nav.hrPolls', icon: Vote, permission: 'hr.attendance.view' },
      {
        to: '/hr/surveys',
        label: 'nav.hrSurveys',
        icon: ListChecks,
        permission: 'hr.attendance.view',
      },
      {
        to: '/hr/feedback',
        label: 'nav.hrFeedback',
        icon: MessageSquareText,
        permission: 'hr.attendance.view',
      },
      {
        to: '/hr/shares',
        label: 'nav.hrShares',
        icon: LocateFixed,
        permission: 'hr.attendance.view',
      },
    ],
  },
  {
    // HR (ADR-0144): the employees' cards like timely.mn, their divisions, the schedules and the
    // time requests.
    label: 'nav.groups.hrPeople',
    items: [
      {
        to: '/hr/staff',
        label: 'nav.hrStaff',
        icon: IdCard,
        permission: 'hr.attendance.view',
      },
      {
        to: '/hr/positions',
        label: 'nav.hrPositions',
        icon: IdCard,
        permission: ['hr.attendance.view', 'hr.attendance.manage'],
      },
      {
        to: '/hr/divisions',
        label: 'nav.hrDivisions',
        icon: Building2,
        permission: 'hr.attendance.view',
      },
      {
        to: '/hr/schedules',
        label: 'nav.hrSchedules',
        icon: CalendarClock,
        permission: 'hr.attendance.view',
      },
      {
        // A leader types the shifts of their own people (ADR-0391).
        to: '/hr/roster',
        label: 'nav.hrRoster',
        icon: CalendarCog,
        permission: ['hr.attendance.view', 'hr.team.manage'],
      },
      {
        to: '/hr/requests',
        label: 'nav.hrRequests',
        icon: ClipboardPen,
        permission: ['hr.attendance.view', 'hr.team.manage'],
      },
      { to: '/hr/sites', label: 'nav.hrSites', icon: Map, permission: 'hr.attendance.view' },
    ],
  },
  {
    // Attendance (ADR-0131): the day's board and the log for HR and the owner, the setup for HR;
    // the time report (ADR-0144).
    label: 'nav.groups.hr',
    items: [
      {
        to: '/hr/attendance',
        label: 'nav.hrDashboard',
        icon: UserCheck,
        permission: 'hr.attendance.view',
      },
      {
        to: '/hr/report',
        label: 'nav.hrReport',
        icon: CalendarRange,
        permission: 'hr.attendance.view',
      },
      {
        to: '/hr/cleaning',
        label: 'nav.facilityCleaning',
        icon: SprayCan,
        permission: 'facility.checks.record',
      },
      {
        to: '/hr/handover',
        label: 'nav.facilityHandover',
        icon: ClipboardCheck,
        permission: 'facility.checks.record',
      },
      {
        to: '/hr/equipment',
        label: 'nav.facilityEquipment',
        icon: Wrench,
        permission: 'facility.checks.record',
      },
      {
        to: '/hr/media',
        label: 'nav.facilityMedia',
        icon: HardDrive,
        permission: 'facility.settings.manage',
      },
      {
        to: '/hr/attendance/days',
        label: 'nav.hrDays',
        icon: CalendarCheck,
        permission: 'hr.attendance.view',
      },
      {
        // A person without a phone, registered on a colleague's with a photo (ADR-0398).
        to: '/hr/attendance/photos',
        label: 'nav.hrPhotoPunches',
        icon: ScanFace,
        permission: 'hr.attendance.view',
      },
      {
        to: '/hr/setup',
        label: 'nav.hrSetup',
        icon: MapPinned,
        permission: 'hr.attendance.manage',
      },
    ],
  },
  {
    // Payroll in one window (ADR-0359): the monthly runs, the turns' pay (ADR-0402), the KPI percent, each person's salary, the
    // advances and the rates; a manager who only scores sees the KPI entry alone. KPI templates are
    // history (no entry); their page stays reachable by address.
    label: 'payroll.web.nav.group',
    items: [
      {
        to: '/hr/payroll/runs',
        label: 'payroll.web.nav.runs',
        icon: Calculator,
        permission: 'hr.payroll.view',
      },
      {
        to: '/hr/payroll/turns',
        label: 'payroll.web.nav.turns',
        icon: ArrowLeftRight,
        permission: 'hr.payroll.view',
      },
      {
        to: '/hr/payroll/ratings',
        label: 'payroll.web.nav.ratings',
        icon: ClipboardCheck,
        permission: ['hr.payroll.view', 'hr.payroll.score', 'hr.payroll.manage'],
      },
      {
        to: '/hr/payroll/scoring',
        label: 'payroll.web.nav.scoring',
        icon: Percent,
        permission: ['hr.payroll.score', 'hr.payroll.manage'],
      },
      {
        to: '/hr/payroll/terms',
        label: 'payroll.web.nav.staff',
        icon: WalletCards,
        permission: 'hr.payroll.view',
      },
      {
        to: '/hr/payroll/positions',
        label: 'payroll.web.nav.positions',
        icon: BriefcaseBusiness,
        permission: 'hr.payroll.view',
      },
      {
        to: '/hr/payroll/advances',
        label: 'payroll.web.nav.advances',
        icon: HandCoins,
        permission: 'hr.payroll.view',
      },
      {
        to: '/hr/payroll/settings',
        label: 'payroll.web.nav.settings',
        icon: SlidersHorizontal,
        permission: 'hr.payroll.view',
      },
    ],
  },
  {
    label: 'nav.groups.finance',
    items: [
      { to: '/finance/payments', label: 'nav.payments', icon: Coins, permission: 'finance.read' },
      {
        to: '/finance/ebarimt-receipts',
        label: 'nav.ebarimtReceipts',
        icon: ReceiptText,
        // ADR-0344: the receipts alone may be opened to one who reads nothing else of «Санхүү».
        permission: ['finance.read', 'finance.ebarimt.read'],
      },
      { to: '/finance/cash', label: 'nav.cash', icon: WalletCards, permission: 'finance.read' },
      {
        to: '/finance/customers',
        label: 'nav.customerBalances',
        icon: Landmark,
        permission: 'finance.read',
      },
      {
        to: '/finance/settlement-sms',
        label: 'nav.settlementSms',
        icon: MessageSquareText,
        permission: 'finance.read',
      },
      {
        to: '/finance/suppliers',
        label: 'nav.supplierBalances',
        icon: Truck,
        permission: 'finance.read',
      },
      {
        to: '/finance/transactions',
        label: 'nav.transactions',
        icon: ArrowLeftRight,
        permission: 'finance.read',
      },
      {
        to: '/finance/bank-statements',
        label: 'nav.bankStatements',
        icon: FileSpreadsheet,
        permission: 'finance.read',
      },
      {
        to: '/finance/journal',
        label: 'nav.journal',
        icon: BookOpenText,
        permission: 'finance.read',
      },
      {
        to: '/finance/accounts',
        label: 'nav.glAccounts',
        icon: ListTree,
        permission: 'finance.read',
      },
      {
        // A month's purchases against e-Barimt (ADR-0168): for whoever holds its own right.
        to: '/finance/ebarimt',
        label: 'nav.ebarimtCheck',
        icon: ReceiptText,
        permission: 'ebarimt.check.read',
      },
      {
        // Erkhet's customers and items against Bto's (ADR-0203): for whoever holds its own right.
        to: '/finance/erkhet',
        label: 'nav.erkhetSync',
        icon: GitCompareArrows,
        permission: 'erkhet.sync.read',
      },
      {
        to: '/finance/trial-balance',
        label: 'nav.trialBalance',
        icon: Scale,
        permission: 'finance.read',
      },
      {
        to: '/finance/statements',
        label: 'nav.statements',
        icon: FileChartColumn,
        permission: 'finance.read',
      },
      {
        to: '/finance/vat',
        label: 'nav.vatReport',
        icon: Percent,
        permission: 'finance.read',
      },
      {
        to: '/finance/opening-check',
        label: 'nav.openingCheck',
        icon: ClipboardCheck,
        permission: 'finance.read',
      },
      {
        to: '/finance/periods',
        label: 'nav.financePeriods',
        icon: CalendarCheck,
        permission: 'finance.read',
      },
      {
        to: '/finance/settings',
        label: 'nav.financeSettings',
        icon: Settings,
        permission: 'finance.settings.manage',
      },
    ],
  },
  {
    // Erkhet's reports on Bto's books (ADR-0133): a prompt, the paper, the lines on a double click.
    label: 'nav.groups.books',
    items: [
      {
        to: '/reports/party-ledger',
        label: 'nav.reportsPartyLedger',
        icon: BookUser,
        permission: 'finance.read',
      },
      {
        to: '/reports/money-ledger',
        label: 'nav.reportsMoneyLedger',
        icon: Wallet,
        permission: 'finance.read',
      },
      {
        to: '/reports/stock-balance',
        label: 'nav.reportsStockBalance',
        icon: Boxes,
        permission: 'reports.view',
      },
      {
        to: '/reports/product-sales',
        label: 'nav.reportsProductSales',
        icon: ShoppingBasket,
        permission: 'reports.view',
      },
      {
        to: '/reports/stock-documents',
        label: 'nav.reportsStockDocuments',
        icon: FileStack,
        permission: 'reports.view',
      },
    ],
  },
  {
    // The management reports (ADR-0108): margins only behind reports.margins.view.
    label: 'nav.groups.reports',
    items: [
      {
        to: '/reports/dashboard',
        label: 'nav.reportsDashboard',
        icon: Gauge,
        permission: 'reports.view',
      },
      {
        // «Ашгийн самбар» (ADR-0237): the profit dashboard, margins only.
        to: '/reports/profit-board',
        label: 'nav.reportsProfitBoard',
        icon: ChartColumnBig,
        permission: 'reports.margins.view',
      },
      {
        to: '/reports/aging',
        label: 'nav.reportsAging',
        icon: CalendarClock,
        permission: 'reports.view',
      },
      {
        to: '/reports/profit',
        label: 'nav.reportsProfit',
        icon: TrendingUp,
        permission: 'reports.margins.view',
      },
      {
        to: '/reports/stock',
        label: 'nav.reportsStock',
        icon: PackageSearch,
        permission: 'reports.view',
      },
      {
        to: '/reports/suppliers',
        label: 'nav.reportsSuppliers',
        icon: ChartBar,
        permission: 'reports.margins.view',
      },
      {
        // One supplier's rep, products sold and halls (owner 2026-12-21, «Милко нийлүүлэгч»).
        to: '/reports/supplier-sales',
        label: 'nav.reportsSupplierSales',
        icon: Factory,
        permission: 'reports.view',
      },
      {
        // The goods received in a period with pictures and prices, as a PDF for customers
        // (owner 2026-12-21).
        to: '/reports/received-products',
        label: 'nav.reportsReceivedProducts',
        icon: PackageOpen,
        permission: 'reports.view',
      },
    ],
  },
  {
    label: 'nav.groups.pos',
    items: [
      // ADR-0394: the plans' progress, the tills' sales and the best sellers, for everyone.
      { to: '/pos/progress', label: 'nav.posProgress', icon: ChartColumnBig },
      { to: '/pos/shifts', label: 'nav.posShifts', icon: Timer, permission: 'pos.read' },
      { to: '/pos/sales', label: 'nav.posSales', icon: ShoppingBasket, permission: 'pos.read' },
      // ADR-0310: the tills' hand-ins and differences by month, with the charts.
      { to: '/pos/handins', label: 'nav.posHandins', icon: Scale, permission: 'pos.read' },
      {
        // ADR-0386: the tills' monthly sales plans and how far each got.
        to: '/pos/plans',
        label: 'nav.posPlans',
        icon: Target,
        permission: ['pos.plans.view', 'pos.plans.manage'],
      },
      { to: '/pos/voids', label: 'nav.posVoids', icon: Undo2, permission: 'pos.read' },
      {
        // A till's sale taken back at the office: money back or other goods (ADR-0350).
        to: '/pos/office-returns',
        label: 'nav.posOfficeReturns',
        icon: PackageX,
        permission: 'pos.returns.manage',
      },
      {
        // The sellers' deliveries from suppliers and the floor organizer's review (ADR-0272).
        to: '/pos/receivings',
        label: 'nav.posReceivings',
        icon: PackageCheck,
        permission: [
          'inventory.store_receivings.manage',
          'inventory.store_receivings.approve',
          'inventory.store_receivings.price_alerts',
          'inventory.costs.manage',
        ],
      },
      {
        // The hall's orders to the warehouse and what their goods became (ADR-0309).
        to: '/pos/conversions',
        label: 'nav.posConversions',
        icon: Repeat,
        permission: 'pos.conversions.manage',
      },
      {
        to: '/pos/approval-code',
        label: 'nav.posApprovalCode',
        icon: ShieldCheck,
        permission: 'pos.approval.codes',
      },
      {
        to: '/pos/vouchers',
        label: 'nav.posVouchers',
        icon: TicketPercent,
        permission: 'pos.read',
      },
      {
        to: '/pos/members',
        label: 'nav.posMembers',
        icon: IdCard,
        permission: 'pos.loyalty.manage',
      },
      { to: '/pos/cashiers', label: 'nav.posCashiers', icon: KeyRound, permission: 'pos.read' },
      {
        to: '/pos/quick-buttons',
        label: 'nav.posQuickButtons',
        icon: LayoutGrid,
        permission: 'pos.read',
      },
      {
        to: '/pos/receipt-templates',
        label: 'nav.posReceiptTemplates',
        icon: ReceiptText,
        permission: 'pos.read',
      },
      {
        to: '/pos/settings',
        label: 'nav.posSettings',
        icon: Settings,
        permission: 'pos.manage',
      },
      {
        to: '/pos/test-till',
        label: 'nav.posTestTill',
        icon: TabletSmartphone,
        permission: 'pos.manage',
        devOnly: true,
      },
    ],
  },
  {
    // «Апп» (ADR-0127): every setting of the two mobile apps — the customer app «Bto300» and the
    // staff app — in one place; the old «Систем» addresses redirect here.
    label: 'nav.groups.app',
    items: [
      {
        to: '/app/home',
        label: 'nav.appHome',
        icon: House,
        permission: 'customer.home.manage',
        also: ['/system/customer-app'],
      },
      {
        to: '/app/products',
        label: 'nav.appProducts',
        icon: Package,
        permission: 'customer.home.manage',
      },
      {
        to: '/app/orders',
        label: 'nav.appOrders',
        icon: ShoppingBag,
        permission: ['sales.boards.manage', 'customer.home.manage'],
      },
      {
        to: '/app/contacts',
        label: 'nav.appContacts',
        icon: Phone,
        permission: 'identity.settings.read',
      },
      {
        to: '/app/notices',
        label: 'nav.appNotices',
        icon: Megaphone,
        permission: 'notifications.send',
        also: ['/system/app-notices'],
      },
      {
        to: '/app/stores',
        label: 'nav.appStores',
        icon: Store,
        permission: 'partners.customers.read',
      },
      {
        to: '/app/general',
        label: 'nav.appGeneral',
        icon: Palette,
        permission: 'customer.home.manage',
      },
      {
        // ADR-0278: who sees which staff-app menu, and the menus added to one person (ADMIN).
        to: '/app/staff-menus',
        label: 'nav.appStaffMenus',
        icon: ListChecks,
        permission: 'identity.users.manage',
      },
    ],
  },
  {
    label: 'nav.groups.ai',
    items: [
      { to: '/ai', label: 'nav.aiAssistant', icon: Sparkles, permission: 'ai.ask' },
      {
        to: '/ai/reports',
        label: 'nav.aiReports',
        icon: FileChartColumn,
        permission: 'ai.ask',
      },
      // ADR-0261: advertising pictures made by an image model from the skills.
      {
        to: '/ai/marketing',
        label: 'nav.marketing',
        icon: ImagePlus,
        permission: 'marketing.images.create',
      },
    ],
  },
  {
    // Official papers (албан тоот, тушаал, журам, тодорхойлолт …) filled from templates and printed;
    // every staff member may open it (owner 2026-12-21: no secretary, anyone writes them).
    label: 'nav.groups.documents',
    items: [{ to: '/documents', label: 'nav.officeDocuments', icon: ScrollText }],
  },
  // «Систем» in four parts, so the long list reads at a glance (owner 2026-12-02): the
  // organisation, rights and settings, the watch over the system, and the help.
  {
    label: 'nav.groups.systemOrg',
    items: [
      // ADR-0084: the Finance Core company; everyone reads it, finance.settings.manage edits it.
      { to: '/company', label: 'nav.company', icon: Briefcase, permission: 'finance.read' },
      {
        to: '/structure',
        label: 'nav.structure',
        icon: Network,
        permission: 'identity.org.manage',
      },
      {
        to: '/branches',
        label: 'nav.branches',
        icon: Building2,
        permission: 'identity.org.manage',
      },
      {
        to: '/warehouses',
        label: 'nav.warehouses',
        icon: Warehouse,
        permission: 'identity.org.manage',
      },
    ],
  },
  {
    label: 'nav.groups.systemAccess',
    items: [
      // ADR-0275: rights are given by position («Хүний нөөц → Албан тушаал»); no «Дүр» page.
      {
        to: '/settings',
        label: 'nav.settings',
        icon: Settings,
        permission: 'identity.settings.read',
      },
      // ADR-0226: the printers price labels go to (a LAN printer or a PC's bridge).
      { to: '/system/printers', label: 'nav.printers', icon: Printer, permission: 'pos.manage' },
      // ADR-0232: the phone lines the AI answers outside working hours.
      {
        to: '/system/phone-lines',
        label: 'nav.phoneLines',
        icon: Phone,
        permission: 'phone.lines.manage',
      },
      {
        to: '/imports',
        label: 'nav.imports',
        icon: FileSpreadsheet,
        permission: 'imports.manage',
      },
    ],
  },
  {
    label: 'nav.groups.systemMonitor',
    items: [
      { to: '/system/status', label: 'nav.systemStatus', icon: Activity },
      { to: '/audit', label: 'nav.audit', icon: ScrollText, permission: 'identity.audit.read' },
      // ADR-0197: which screens are opened, and which nobody opens.
      {
        to: '/system/usage',
        label: 'nav.screenUsage',
        icon: MousePointerClick,
        permission: 'identity.audit.read',
      },
    ],
  },
  {
    label: 'nav.groups.systemHelp',
    items: [
      // ADR-0214: the how-to articles; open to everyone who is signed in.
      { to: '/guide', label: 'nav.guide', icon: LifeBuoy },
      // ADR-0251: what changed in Bto, newest first; open to everyone who is signed in.
      { to: '/news', label: 'nav.news', icon: Megaphone },
    ],
  },
];

/**
 * The groups and entries a user with these permissions sees; a `soon` entry comes `locked` unless
 * the user is the admin.
 */
export function visibleNav(permissions: readonly Permission[], admin = false): NavGroup[] {
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items
      .filter(
        (item) =>
          (!item.permission ||
            [item.permission].flat().some((permission) => permissions.includes(permission))) &&
          (!item.devOnly || import.meta.env.DEV),
      )
      .map((item) => (isLocked(item, admin) ? { ...item, locked: true } : item)),
  })).filter((group) => group.items.length > 0);
}

/** A `soon` entry is shut to everyone but the admin while the shelves are on hold (`BINS_SOON`). */
export function isLocked(item: NavItem, admin: boolean): boolean {
  return item.soon === true && BINS_SOON && !admin;
}

export type ModuleKey =
  | 'sales'
  | 'inventory'
  | 'catalog'
  | 'partners'
  | 'hr'
  | 'finance'
  | 'reports'
  | 'pos'
  | 'app'
  | 'system'
  | 'ai'
  | 'documents';

export interface NavModule {
  key: ModuleKey;
  label: `nav.modules.${ModuleKey}`;
  icon: LucideIcon;
  /** The menu groups the module holds, in the menu's order. */
  groups: readonly NavGroupKey[];
  /** Shown on the top bar's right as an icon (⚙, ✨) instead of among the modules (ADR-0114). */
  tool?: boolean;
}

/**
 * The top bar's modules (ADR-0114): the menu groups gathered into areas that fit one line at
 * 1366 px (the pills drop their arrows below 2xl) — «Бараа» holds the catalogue, prices and
 * segments, «Санхүү» the books, «Тайлан» Erkhet's reports and the management reports (ADR-0133),
 * «Апп» the two mobile apps' settings (ADR-0127), «AI» the assistant and the marketing pictures
 * (owner 2026-12-02). «Систем» is a tool at the bar's right. Every group belongs to exactly one
 * module (a test proves it).
 */
export const NAV_MODULES: readonly NavModule[] = [
  { key: 'sales', label: 'nav.modules.sales', icon: ShoppingCart, groups: ['nav.groups.sales'] },
  {
    key: 'inventory',
    label: 'nav.modules.inventory',
    icon: Warehouse,
    groups: ['nav.groups.inventory', 'nav.groups.procurement', 'nav.groups.inventorySoon'],
  },
  {
    key: 'catalog',
    label: 'nav.modules.catalog',
    icon: Package,
    groups: ['nav.groups.catalog', 'nav.groups.pricing', 'nav.groups.segments'],
  },
  {
    key: 'partners',
    label: 'nav.modules.partners',
    icon: Users,
    groups: ['nav.groups.partners'],
  },
  {
    key: 'hr',
    label: 'nav.modules.hr',
    icon: IdCard,
    groups: [
      'nav.groups.hrMain',
      'nav.groups.hrCommunity',
      'nav.groups.hrPeople',
      'nav.groups.hr',
      'payroll.web.nav.group',
    ],
  },
  // «Бичиг баримт»: official papers from templates, for an office with no secretary (owner 2026-12-21).
  {
    key: 'documents',
    label: 'nav.modules.documents',
    icon: FileStack,
    groups: ['nav.groups.documents'],
  },
  {
    key: 'finance',
    label: 'nav.modules.finance',
    icon: Landmark,
    groups: ['nav.groups.finance'],
  },
  {
    key: 'reports',
    label: 'nav.modules.reports',
    icon: FileChartColumn,
    groups: ['nav.groups.books', 'nav.groups.reports'],
  },
  { key: 'pos', label: 'nav.modules.pos', icon: Store, groups: ['nav.groups.pos'] },
  { key: 'app', label: 'nav.modules.app', icon: Smartphone, groups: ['nav.groups.app'] },
  // «AI» after «Апп» on the bar (owner 2026-12-02).
  { key: 'ai', label: 'nav.modules.ai', icon: Sparkles, groups: ['nav.groups.ai'] },
  {
    key: 'system',
    label: 'nav.modules.system',
    icon: Settings,
    groups: [
      'nav.groups.systemOrg',
      'nav.groups.systemAccess',
      'nav.groups.systemMonitor',
      'nav.groups.systemHelp',
    ],
    tool: true,
  },
];

/** A module with the groups and entries a user with these permissions sees in it. */
export interface VisibleModule extends NavModule {
  sections: NavGroup[];
}

/** The modules a user sees: those with at least one permitted page. */
export function visibleModules(permissions: readonly Permission[], admin = false): VisibleModule[] {
  const groups = visibleNav(permissions, admin);
  return NAV_MODULES.map((module) => ({
    ...module,
    sections: groups.filter((group) => module.groups.includes(group.label)),
  })).filter((module) => module.sections.length > 0);
}

/** A module's own page, listing its pages (ADR-0114). */
export const modulePath = (key: ModuleKey) => `/m/${key}`;

export function moduleOfGroup(group: NavGroupKey): NavModule {
  const found = NAV_MODULES.find((module) => module.groups.includes(group));
  if (!found) throw new Error(`menu group ${group} has no module`);
  return found;
}

/**
 * Where a path sits in the menu: the module, the group and the entry whose page it is or lies
 * below (the longest matching entry), `exact` on the entry's own (list) page. Searched in the whole
 * menu, so a transfer opened by its link still knows it belongs to «Шилжүүлэг». Feeds the
 * breadcrumb trail, the lit module of the top bar and the recent pages (ADR-0042, ADR-0114).
 */
export function navTrail(
  pathname: string,
): { module: NavModule; group: NavGroup; item: NavItem; exact: boolean } | null {
  let best: { group: NavGroup; item: NavItem; length: number } | null = null;
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      for (const path of [item.to, ...(item.also ?? [])]) {
        const inside = pathname === path || pathname.startsWith(`${path}/`);
        if (inside && (!best || path.length > best.length)) {
          best = { group, item, length: path.length };
        }
      }
    }
  }
  return best
    ? {
        module: moduleOfGroup(best.group.label),
        group: best.group,
        item: best.item,
        exact: pathname === best.item.to,
      }
    : null;
}

export interface QuickAction {
  to: string;
  label: QuickActionKey;
  icon: LucideIcon;
  /** Every right the shortcut needs: to do the thing and to open the page it lands on. */
  permission?: Permission | readonly Permission[];
}

/**
 * The home page's shortcuts to the day's work, each behind the right to do it (ADR-0042), in the
 * menu's order (ADR-0066): an order, the warehouse's documents, the catalogue, prices, a payment,
 * the assistant. A name never repeats a menu entry's (docs/ui.md §5).
 */
export const QUICK_ACTIONS: readonly QuickAction[] = [
  {
    to: '/sales/boards?new=1',
    label: 'home.actions.newOrder',
    icon: ShoppingCart,
    permission: ['sales.orders.read', 'sales.orders.manage'],
  },
  {
    to: '/inventory/receipts/new',
    label: 'home.actions.newReceipt',
    icon: PackagePlus,
    permission: 'inventory.receipts.manage',
  },
  {
    to: '/inventory/transfers?new=1',
    label: 'home.actions.newTransfer',
    icon: ArrowLeftRight,
    permission: 'inventory.transfers.manage',
  },
  {
    to: '/inventory/stocktakes?new=1',
    label: 'home.actions.newStocktake',
    icon: ClipboardCheck,
    permission: 'inventory.stocktakes.manage',
  },
  {
    to: '/catalog/products/new',
    label: 'home.actions.newProduct',
    icon: Package,
    permission: 'catalog.products.register',
  },
  { to: '/catalog/scan', label: 'home.actions.scan', icon: ScanBarcode },
  { to: '/pricing/quote', label: 'home.actions.quote', icon: Calculator },
  {
    to: '/finance/payments?new=1',
    label: 'home.actions.recordPayment',
    icon: HandCoins,
    permission: ['finance.read', 'finance.payments.record'],
  },
  { to: '/ai', label: 'home.actions.askAi', icon: Sparkles, permission: 'ai.ask' },
];

export function visibleQuickActions(permissions: readonly Permission[]): QuickAction[] {
  return QUICK_ACTIONS.filter((action) => {
    const needed = action.permission === undefined ? [] : [action.permission].flat();
    return needed.every((permission) => permissions.includes(permission));
  });
}

/** A count of the inventory or pricing attention endpoints (ADR-0047 #7). */
export type AttentionCount =
  | 'transfersToShip'
  | 'transfersToReceive'
  | 'transfersToConfirm'
  | 'adjustmentsToApprove'
  | 'stocktakesToReview'
  | 'receiptsToCost'
  | 'receiptsToArrive'
  | 'lowStock'
  | 'productsWaitingForPrices'
  | 'overdueReceivables'
  | 'shiftsToHandOver'
  | 'expiryExpired'
  | 'expiryDueSoon'
  | 'expirySoldOut'
  | 'photoPunches';

export interface AttentionTile {
  count: AttentionCount;
  label: AttentionLabel;
  icon: LucideIcon;
  /** Already late (past its date, past its due day): red and first on the home page. */
  urgent?: boolean;
  /** The right that does the work; without it the tile never shows. */
  permission: Permission;
  /** The list the tile opens, already filtered (the low-stock tile adds its warehouse). */
  to: string;
}

/** The home page's «Анхаарах» tiles, in this order; each shows only while its count is above 0. */
export const ATTENTION_TILES: readonly AttentionTile[] = [
  {
    count: 'transfersToReceive',
    label: 'home.attention.transfersToReceive',
    icon: PackageCheck,
    permission: 'inventory.transfers.manage',
    to: '/inventory/transfers?direction=INCOMING&status=SHIPPED',
  },
  {
    count: 'transfersToShip',
    label: 'home.attention.transfersToShip',
    icon: Truck,
    permission: 'inventory.transfers.manage',
    to: '/inventory/transfers?direction=OUTGOING&status=REQUESTED',
  },
  {
    count: 'transfersToConfirm',
    label: 'home.attention.transfersToConfirm',
    icon: PackageCheck,
    permission: 'inventory.transfers.manage',
    to: '/inventory/transfers?direction=OUTGOING&status=COUNTED',
  },
  {
    count: 'adjustmentsToApprove',
    label: 'home.attention.adjustments',
    icon: SlidersHorizontal,
    permission: 'inventory.adjustments.approve',
    to: '/inventory/adjustments?status=SUBMITTED',
  },
  {
    count: 'stocktakesToReview',
    label: 'home.attention.stocktakes',
    icon: ClipboardCheck,
    permission: 'inventory.stocktakes.approve',
    to: '/inventory/stocktakes?status=REVIEW',
  },
  {
    count: 'receiptsToCost',
    label: 'home.attention.receiptsToCost',
    icon: ReceiptText,
    permission: 'inventory.costs.manage',
    to: '/inventory/receipts?costing=pending',
  },
  {
    count: 'receiptsToArrive',
    label: 'home.attention.receiptsToArrive',
    icon: PackagePlus,
    permission: 'inventory.receipts.manage',
    to: '/inventory/arrivals',
  },
  {
    count: 'productsWaitingForPrices',
    label: 'home.attention.productsWaitingForPrices',
    icon: Tag,
    permission: 'pricing.prices.manage',
    to: '/catalog/pending',
  },
  {
    count: 'overdueReceivables',
    label: 'home.attention.overdueReceivables',
    icon: CalendarClock,
    urgent: true,
    permission: 'finance.read',
    to: '/finance/customers?overdue=1',
  },
  {
    count: 'shiftsToHandOver',
    label: 'home.attention.shiftsToHandOver',
    icon: Hourglass,
    permission: 'finance.payments.record',
    to: '/pos/shifts?status=CLOSED',
  },
  {
    count: 'lowStock',
    label: 'home.attention.lowStock',
    icon: PackageMinus,
    permission: 'inventory.transfers.manage',
    to: '/inventory/low-stock',
  },
  // The old system's daily digest, live instead (ADR-0172 #10).
  {
    count: 'expiryExpired',
    label: 'home.attention.expiryExpired',
    icon: CalendarX2,
    urgent: true,
    permission: 'expiry.items.manage',
    to: '/inventory/expiry?view=EXPIRED',
  },
  {
    count: 'expiryDueSoon',
    label: 'home.attention.expiryDueSoon',
    icon: CalendarClock,
    permission: 'expiry.items.manage',
    to: '/inventory/expiry?view=URGENT',
  },
  // Markdowns that sold every entered unit: check the goods are really gone (ADR-0358 #2).
  {
    count: 'expirySoldOut',
    label: 'home.attention.expirySoldOut',
    icon: PackageSearch,
    permission: 'expiry.items.manage',
    to: '/inventory/expiry?view=SOLD_OUT_CHECK',
  },
  {
    count: 'photoPunches',
    label: 'home.attention.photoPunches',
    icon: ScanFace,
    permission: 'hr.attendance.manage',
    to: '/hr/attendance/photos',
  },
];
