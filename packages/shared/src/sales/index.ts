import type { Decimal } from '../money';
import { normalizeMnPhone } from '../phone';
import { addDays, businessDate, businessInstant, isIsoDate } from '../time';

/**
 * Customer orders (architecture §5.6, ADR-0055): the states, how an order is fulfilled and paid,
 * the limits, and the checks of an order header the api and the web share. Messages live in
 * mn.json under `sales`.
 */
export const ORDER_STATUSES = [
  'DRAFT',
  'SUBMITTED',
  'APPROVAL_PENDING',
  'CONFIRMED',
  'PICKING',
  'PACKED',
  'DISPATCHED',
  'DELIVERED',
  'DELIVERY_FAILED',
  'INVOICED',
  'CLOSED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * Where an order came from; the office enters ADMIN orders. PHONE_AI is the phone line's AI agent
 * (ADR-0232): a draft a caller confirmed by voice, waiting for the office like an app order.
 */
export const ORDER_CHANNELS = ['ADMIN', 'CUSTOMER_APP', 'SALES_REP', 'POS', 'PHONE_AI'] as const;

/**
 * Why the system made an order by itself: HALL_MIN — a hall's products at their minimum (ADR-0330);
 * HALL_STOCK_OUT — a hall's products that sold there and ran out, without a minimum (ADR-0361).
 */
export const AUTO_ORDER_REASONS = ['HALL_MIN', 'HALL_STOCK_OUT'] as const;
/** ADR-0361: the default and the bounds of a hall's «sold here» window, in days. */
export const STOCK_OUT_DAYS = { default: 30, min: 1, max: 365 } as const;
export type AutoOrderReason = (typeof AUTO_ORDER_REASONS)[number];

/**
 * The channels whose orders come from the customer without a staff author (ADR-0079 #5, ADR-0232
 * #8): they land only on a stage without an action, in a SALES pipeline every reader sees.
 */
export const UNATTENDED_CHANNELS = ['CUSTOMER_APP', 'PHONE_AI'] as const;
export type UnattendedChannel = (typeof UNATTENDED_CHANNELS)[number];

export function isUnattendedChannel(channel: OrderChannel): channel is UnattendedChannel {
  return (UNATTENDED_CHANNELS as readonly string[]).includes(channel);
}
export type OrderChannel = (typeof ORDER_CHANNELS)[number];

/** PICKUP: the customer collects at the warehouse; DELIVERY: a company truck brings it. */
export const FULFILMENTS = ['PICKUP', 'DELIVERY'] as const;
export type Fulfilment = (typeof FULFILMENTS)[number];

/** How the customer means to pay (owner 2026-10-15); finance uses it from delivery 3. */
export const PAYMENT_METHODS = ['CASH', 'BANK_TRANSFER', 'CREDIT'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/**
 * What a stage does when a card arrives (ADR-0056 #3): nothing; CONFIRM submits a draft (number,
 * prices, reservations — the "incomplete sale"); PICK starts picking; SALE issues the picked stock
 * out of STAGING (the "main sale"); TRANSFER moves the picked goods out of STAGING into the
 * pipeline's store warehouse as a received push transfer, no sale (ADR-0125); CANCEL cancels with
 * a reason.
 */
export const STAGE_ACTIONS = ['NONE', 'CONFIRM', 'PICK', 'SALE', 'TRANSFER', 'CANCEL'] as const;
export type StageAction = (typeof STAGE_ACTIONS)[number];

/**
 * Whose VAT receipt a SALE stage with «e-Barimt гаргах» issues (ADR-0302, owner 2026-12-08):
 * CUSTOMER — the order's customer as registered (ADR-0185 #4); CITIZEN — always a citizen's (B2C)
 * receipt; ORGANIZATION — an organisation's (B2B) receipt on the register number typed at the move.
 */
export const EBARIMT_BUYERS = ['CUSTOMER', 'CITIZEN', 'ORGANIZATION'] as const;
export type EbarimtBuyer = (typeof EBARIMT_BUYERS)[number];

/** The buyer a sale on an e-Barimt stage chose for its receipt (`EBARIMT_BUYERS` but CUSTOMER). */
export const EBARIMT_BUYER_CHOICES = ['CITIZEN', 'ORGANIZATION'] as const;
export type EbarimtBuyerChoice = (typeof EBARIMT_BUYER_CHOICES)[number];

/**
 * A pipeline sells to customers or moves goods into its store (ADR-0126 #1): a SALES pipeline
 * ends in the main sale, a TRANSFER pipeline in the transfer to its store.
 */
export const PIPELINE_KINDS = ['SALES', 'TRANSFER'] as const;
export type PipelineKind = (typeof PIPELINE_KINDS)[number];

/** The stage actions each kind of pipeline offers (ADR-0126 #1). */
export const KIND_STAGE_ACTIONS: Readonly<Record<PipelineKind, readonly StageAction[]>> = {
  SALES: ['NONE', 'CONFIRM', 'PICK', 'SALE', 'CANCEL'],
  TRANSFER: ['NONE', 'CONFIRM', 'PICK', 'TRANSFER', 'CANCEL'],
};

/**
 * A warehouse's part of an order (ADR-0126 #2): waiting for a picker, being picked by one, done
 * (its goods in that warehouse's STAGING).
 */
export const PICK_STATUSES = ['OPEN', 'PICKING', 'DONE'] as const;
export type PickStatus = (typeof PICK_STATUSES)[number];

/** The documents a stage may print when a card arrives. */
export const PRINT_KINDS = ['PICK_LIST', 'DELIVERY_NOTE'] as const;
export type PrintKind = (typeof PRINT_KINDS)[number];

/**
 * Who sees a pipeline (ADR-0057 #2): PUBLIC = every holder of `sales.orders.read`; PRIVATE = its
 * VIEW roles (MANAGE and ALL_ORDERS imply VIEW).
 */
export const PIPELINE_VISIBILITIES = ['PUBLIC', 'PRIVATE'] as const;
export type PipelineVisibility = (typeof PIPELINE_VISIBILITIES)[number];

/**
 * Rights on a pipeline: VIEW (a private pipeline), MANAGE (configure it, see all its orders),
 * ALL_ORDERS (see every order of an own-orders-only pipeline, not only one's own).
 */
export const PIPELINE_RIGHTS = ['VIEW', 'MANAGE', 'ALL_ORDERS'] as const;
export type PipelineRight = (typeof PIPELINE_RIGHTS)[number];
/**
 * Rights on a stage. VIEW, EDIT and MOVE open it to the roles named; HIDE closes it to them, a
 * holder of `sales.boards.manage` too (ADR-0387).
 */
export const STAGE_RIGHTS = ['VIEW', 'EDIT', 'MOVE', 'HIDE'] as const;
export type StageRight = (typeof STAGE_RIGHTS)[number];

/**
 * How a stage orders its cards, the same for everyone (ADR-0057 #6): newest or oldest first,
 * the nearest delivery date first, the largest total first, the longest in the stage first.
 */
export const CARD_SORTS = ['NEWEST', 'OLDEST', 'DELIVERY', 'TOTAL', 'WAITING'] as const;
export type CardSort = (typeof CARD_SORTS)[number];

export const BOARD_LIMITS = {
  maxName: 80,
  maxStages: 30,
  maxBoards: 50,
  maxPipelines: 100,
  /** Cards a stage shows on the board; the list view holds the rest. */
  cardsPerStage: 200,
  /** Orders printed on one page. */
  maxPrint: 100,
  /** Taken-off lines a card names (ADR-0175 #2); the dialog lists them all. */
  excludedOnCard: 20,
} as const;

/**
 * «Ачилтаар бэлдэх» (ADR-0280): a batch holds at least two orders of one stage and at most
 * `maxOrders`; an order joins while it is in one of `BATCH_STATUSES` (before the main transaction).
 */
export const BATCH_LIMITS = { minOrders: 2, maxOrders: 50 } as const;
export const BATCH_STATUSES: readonly OrderStatus[] = ['DRAFT', 'CONFIRMED', 'PICKING', 'PACKED'];

/** The states an order may be edited in (ADR-0056 #4): until picking starts. */
export const EDITABLE_STATUSES: readonly OrderStatus[] = ['DRAFT', 'CONFIRMED'];

/**
 * Where an admin (`sales.boards.manage`) may still change the lines (ADR-0126 #4): until the main
 * sale or the transfer; a changed warehouse's picked goods go back to their shelves.
 */
export const MANAGER_EDITABLE_STATUSES: readonly OrderStatus[] = [
  'DRAFT',
  'CONFIRMED',
  'PICKING',
  'PACKED',
];

/**
 * Where the «Засвар» of the board (ADR-0175) changes lines in place: reserved and picking orders,
 * and packed ones for whoever may open a confirmed part again (a lead or the office).
 */
export const LINE_EDIT_STATUSES: readonly OrderStatus[] = ['CONFIRMED', 'PICKING', 'PACKED'];

/**
 * What an order holds of the stock, as a board card labels it (owner 2026-12-08): nothing, a
 * reservation, picked goods waiting in STAGING, a sale already issued, or an order that went
 * through the sale with every line prepared as 0, so nothing left and no invoice was made
 * (`EMPTY`, owner 2026-12-14, order 20261210_0085).
 */
export const CARD_STOCK_STATES = ['NONE', 'RESERVED', 'PICKED', 'SOLD', 'EMPTY'] as const;
export type CardStockState = (typeof CARD_STOCK_STATES)[number];

/**
 * The card's stock label: sold (or, when no line was prepared above 0, sold with nothing in it),
 * else picked goods waiting in STAGING (a partly picked order too, its other lines still
 * reserved), else a reservation, else nothing.
 */
export function cardStockState(
  status: OrderStatus,
  held: { reserved: boolean; picked: boolean },
): CardStockState {
  if (status === 'DELIVERED' || status === 'INVOICED' || status === 'CLOSED')
    return held.picked ? 'SOLD' : 'EMPTY';
  if (held.picked) return 'PICKED';
  return held.reserved ? 'RESERVED' : 'NONE';
}

/**
 * Where the accountant (`sales.orders.party`) changes an order's customer and payment method
 * (ADR-0180): every state before the goods leave.
 */
export const PARTY_EDIT_STATUSES: readonly OrderStatus[] = [
  'DRAFT',
  'CONFIRMED',
  'PICKING',
  'PACKED',
];

/** Lines one «Засвар» save may touch, added ones included. */
export const LINE_EDIT_LIMIT = 3_000;

export function isEditable(status: OrderStatus): boolean {
  return EDITABLE_STATUSES.includes(status);
}

/** The states after which nothing more happens to an order on a board: it may be archived. */
export const FINISHED_STATUSES: readonly OrderStatus[] = [
  'DELIVERED',
  'INVOICED',
  'CLOSED',
  'CANCELLED',
];

export function isFinished(status: OrderStatus): boolean {
  return FINISHED_STATUSES.includes(status);
}

/** The orders still prepared: only on them an urgent mark puts the order first (ADR-0409). */
export const PREPARED_FOR_STATUSES: readonly OrderStatus[] = [
  'DRAFT',
  'SUBMITTED',
  'APPROVAL_PENDING',
  'CONFIRMED',
  'PICKING',
  'PACKED',
];

/** The order goes before the others of its list: marked urgent and not sold, moved or cancelled. */
export function isUrgentNow(order: { urgent: boolean; status: OrderStatus }): boolean {
  return order.urgent && PREPARED_FOR_STATUSES.includes(order.status);
}

/** The hour of the day a promise names (ADR-0409): «өглөө» by noon, «орой» by six. */
const PROMISE_HOURS = { MORNING: '12:00:00', EVENING: '18:00:00' } as const;
export const PROMISE_KEYS = [
  'TODAY_MORNING',
  'TODAY_EVENING',
  'TOMORROW_MORNING',
  'TOMORROW_EVENING',
] as const;
export type PromiseKey = (typeof PROMISE_KEYS)[number];

/** A promise lies at most this many days ahead. */
export const PROMISE_MAX_DAYS = 60;

/**
 * The promises a person may still give on `today` (Ulaanbaatar): an hour already past is left out.
 * Without a time zone library, for the phone (ADR-0061): Ulaanbaatar is UTC+8 all year.
 */
export function promiseChoices(
  today: string,
  now: Date = new Date(),
): { key: PromiseKey; date: string; at: Date }[] {
  return PROMISE_KEYS.map((key) => {
    const date = key.startsWith('TOMORROW') ? addDays(today, 1) : today;
    const hour = PROMISE_HOURS[key.endsWith('MORNING') ? 'MORNING' : 'EVENING'];
    return { key, date, at: new Date(`${date}T${hour}+08:00`) };
  }).filter((choice) => choice.at > now);
}

/** An order without a promise is due this long after its confirmation. */
export const UNPROMISED_HOURS = 24;

/**
 * When an order must be prepared (ADR-0409): the promised time; without one 24 hours after its
 * confirmation (its entry while unconfirmed), and never before its delivery day ends.
 */
export function orderDueAt(order: {
  promisedAt: Date | null;
  confirmedAt: Date | null;
  createdAt: Date;
  /** YYYY-MM-DD. */
  deliveryDate: string;
}): Date {
  if (order.promisedAt) return order.promisedAt;
  const since = order.confirmedAt ?? order.createdAt;
  const waited = new Date(since.getTime() + UNPROMISED_HOURS * 3_600_000);
  const dayEnd = businessInstant(`${addDays(order.deliveryDate, 1)} 00:00:00`);
  return waited > dayEnd ? waited : dayEnd;
}

/**
 * The orders a driver may load onto a truck (ADR-0179 #1): picked (PACKED), or already sold from
 * their picked counts — the company prints the sale before the truck leaves on some boards.
 */
export const LOADABLE_STATUSES: readonly OrderStatus[] = [
  'PACKED',
  'DELIVERED',
  'INVOICED',
  'CLOSED',
];

/** The sold states: a loaded order in one of them may ride to its pipeline's loaded stage. */
export const SOLD_STATUSES: readonly OrderStatus[] = ['DELIVERED', 'INVOICED', 'CLOSED'];

/**
 * How far back the driver's list reaches (ADR-0179 #1): orders picked within this many days, so an
 * old order never loaded (before «Ачилт», or picked up at the warehouse) does not stay on it.
 */
export const LOADING_WINDOW_DAYS = 14;

/** Orders one «Ачсан» press may name. */
export const LOADING_MAX_ORDERS = 100;

/**
 * The company's order number format (ADR-0057 #3): literal characters and the tokens `{year}`,
 * `{month}`, `{day}`, rendered with the day the order is created, then a counter of `digits`
 * digits shared by every pipeline (`20261015_0001`). The pattern ends with a character that is
 * not a digit, so a number splits into exactly one prefix and its counter.
 */
export const ORDER_NUMBER_TOKENS = ['year', 'month', 'day'] as const;
export type OrderNumberToken = (typeof ORDER_NUMBER_TOKENS)[number];
export const ORDER_NUMBER_DEFAULTS = { pattern: '{year}{month}{day}_', digits: 4 } as const;
export const ORDER_NUMBER_LIMITS = { maxPattern: 24, minDigits: 1, maxDigits: 8 } as const;

export type OrderNumberIssue =
  | {
      path: 'pattern';
      code: 'EMPTY' | 'TOO_LONG' | 'UNKNOWN_TOKEN' | 'BAD_CHAR' | 'ENDS_WITH_DIGIT' | 'RESERVED';
    }
  | { path: 'digits'; code: 'RANGE' };

/** Letters (Latin and Mongolian Cyrillic), digits and `-` `_` `.` `/` between the tokens. */
const LITERAL = /^[0-9A-Za-zА-ЯЁӨҮа-яёөү._/-]$/u;
const TOKEN = /\{([a-z]+)\}/g;

/** What is wrong with a number format; an empty list when it may be saved. */
export function orderNumberPatternIssues(pattern: string, digits: number): OrderNumberIssue[] {
  const issues: OrderNumberIssue[] = [];
  if (
    !Number.isInteger(digits) ||
    digits < ORDER_NUMBER_LIMITS.minDigits ||
    digits > ORDER_NUMBER_LIMITS.maxDigits
  ) {
    issues.push({ path: 'digits', code: 'RANGE' });
  }
  if (pattern === '') return [{ path: 'pattern', code: 'EMPTY' }, ...issues];
  if (pattern.length > ORDER_NUMBER_LIMITS.maxPattern) {
    return [{ path: 'pattern', code: 'TOO_LONG' }, ...issues];
  }
  const tokens = [...pattern.matchAll(TOKEN)].map((match) => match[1] ?? '');
  if (tokens.some((token) => !(ORDER_NUMBER_TOKENS as readonly string[]).includes(token))) {
    issues.unshift({ path: 'pattern', code: 'UNKNOWN_TOKEN' });
  } else if ([...pattern.replace(TOKEN, '')].some((char) => !LITERAL.test(char))) {
    issues.unshift({ path: 'pattern', code: 'BAD_CHAR' });
  } else if (/[0-9}]$/.test(pattern)) {
    issues.unshift({ path: 'pattern', code: 'ENDS_WITH_DIGIT' });
  } else if (pattern.toUpperCase().startsWith('SO-')) {
    issues.unshift({ path: 'pattern', code: 'RESERVED' });
  }
  return issues;
}

/** The pattern with its tokens replaced by the parts of `isoDate` (`YYYY-MM-DD`). */
export function orderNumberPrefix(pattern: string, isoDate: string): string {
  const parts: Record<OrderNumberToken, string> = {
    year: isoDate.slice(0, 4),
    month: isoDate.slice(5, 7),
    day: isoDate.slice(8, 10),
  };
  return pattern.replace(TOKEN, (whole, token: string) =>
    token in parts ? parts[token as OrderNumberToken] : whole,
  );
}

/** A number: the prefix and the counter padded to `digits` (never cut when it grows longer). */
export function formatOrderNumber(prefix: string, digits: number, value: number): string {
  return `${prefix}${String(value).padStart(digits, '0')}`;
}

/** The number the pattern gives on `isoDate` for counter `value` (previews and the api). */
export function renderOrderNumber(
  pattern: string,
  digits: number,
  isoDate: string,
  value: number,
): string {
  return formatOrderNumber(orderNumberPrefix(pattern, isoDate), digits, value);
}

/** «Хөдөлгөөний засвар» (ADR-0314): the note that says why a transfer is corrected. */
export const TRANSFER_CORRECTION_LIMITS = { maxNote: 300, maxLines: 3_000 } as const;

/**
 * «Хөдөлгөөн тулгах» (ADR-0375): a transfer order's part from one warehouse, checked by the hall.
 * COUNTING: the seller is scanning; COUNTED: the seller confirmed a difference and the keeper has
 * still to confirm it; RETURNED: the keeper sent it back to be counted again; DONE: closed. A part
 * nobody has touched yet has no row and reads as NOT_CHECKED.
 */
export const TRANSFER_CHECK_STATUSES = ['COUNTING', 'COUNTED', 'RETURNED', 'DONE'] as const;
export type TransferCheckStatus = (typeof TRANSFER_CHECK_STATUSES)[number];
export const TRANSFER_CHECK_STATES = ['NOT_CHECKED', ...TRANSFER_CHECK_STATUSES] as const;
export type TransferCheckState = (typeof TRANSFER_CHECK_STATES)[number];
/** Transfer orders delivered on this Ulaanbaatar day or later are checked (the feature's start). */
export const TRANSFER_CHECKS_FROM = '2026-12-17';
export const TRANSFER_CHECK_LIMITS = { maxReason: 300, maxLines: 3_000 } as const;

export const ORDER_LIMITS = {
  /**
   * No person meets this (owner 2026-12-28 «лимитгүй болго»; it was 300): it is what one stock
   * transfer holds (`MAX_TRANSFER_LINES`) and what a phone can keep in one stored value.
   */
  maxLines: 3_000,
  maxNote: 500,
  maxContactName: 120,
  maxCancelReason: 500,
} as const;

/**
 * States an order may be cancelled from: until its goods leave. A picked order's goods go back to
 * their shelves first (owner 2026-12-08: «Устгах» frees whatever the order held).
 */
export const CANCELLABLE_STATUSES: readonly OrderStatus[] = [
  'DRAFT',
  'SUBMITTED',
  'APPROVAL_PENDING',
  'CONFIRMED',
  'PICKING',
  'PACKED',
];

export function isCancellable(status: OrderStatus): boolean {
  return CANCELLABLE_STATUSES.includes(status);
}

/** The delivery date a new order proposes: tomorrow in Ulaanbaatar. */
export function defaultDeliveryDate(today: string = businessDate()): string {
  return addDays(today, 1);
}

/**
 * The rep app's shop orders (ADR-0068): NEW, the latest to become sale-ready first; PRICE_ASC and
 * PRICE_DESC by one base unit's price in whole packs (the warehouse price), unpriced last.
 */
export const REP_PRODUCT_SORTS = ['NEW', 'PRICE_ASC', 'PRICE_DESC'] as const;
export type RepProductSort = (typeof REP_PRODUCT_SORTS)[number];

/**
 * Products a price sort orders at most. A price sort reads every product the filters keep; above
 * this it is refused with the count (SELECTION_TOO_LARGE), never cut short.
 */
export const REP_PRICE_SORT_MAX = 100_000;

/** Days one request of the rep's orders may span, both ends included. */
export const REP_ORDER_RANGE_MAX_DAYS = 366;

/**
 * The rep app's order-history state filter: DRAFT; ACTIVE, submitted but not yet delivered; SOLD,
 * delivered (invoiced and closed included); CANCELLED.
 */
export const REP_ORDER_STATES = ['DRAFT', 'ACTIVE', 'SOLD', 'CANCELLED'] as const;
export type RepOrderState = (typeof REP_ORDER_STATES)[number];

const REP_ORDER_STATE_STATUSES: Record<RepOrderState, readonly OrderStatus[]> = {
  DRAFT: ['DRAFT'],
  ACTIVE: [
    'SUBMITTED',
    'APPROVAL_PENDING',
    'CONFIRMED',
    'PICKING',
    'PACKED',
    'DISPATCHED',
    'DELIVERY_FAILED',
  ],
  SOLD: ['DELIVERED', 'INVOICED', 'CLOSED'],
  CANCELLED: ['CANCELLED'],
};

/** The order statuses a rep's state filter keeps; every status belongs to exactly one state. */
export function repOrderStatusesOf(state: RepOrderState): readonly OrderStatus[] {
  return REP_ORDER_STATE_STATUSES[state];
}

/**
 * The rep app's map: a store the rep ordered for within this many days, today included, is fresh;
 * any other store (or one never ordered for) is shown as waiting for a visit.
 */
export const REP_MAP_FRESH_DAYS = 7;

/**
 * True when a store has no order, or its last order's Ulaanbaatar day lies before the fresh window
 * (`today` and the REP_MAP_FRESH_DAYS - 1 days before it). Both dates are `YYYY-MM-DD`.
 */
export function storeIsStale(lastOrderDate: string | null, today: string): boolean {
  return lastOrderDate === null || lastOrderDate < addDays(today, -(REP_MAP_FRESH_DAYS - 1));
}

/**
 * The customer app's stock in three words (ADR-0079 #4): the number never reaches a customer.
 * OUT when nothing is free; LOW below the product's minimum level in its home warehouse when one
 * is set, otherwise below one whole pack, otherwise below CUSTOMER_LOW_STOCK_BASE base units.
 */
export const STOCK_WORDS = ['IN', 'LOW', 'OUT'] as const;
export type StockWord = (typeof STOCK_WORDS)[number];

/** «Цөөхөн» for a product with neither a minimum level nor a pack (Claude's default, ADR-0079 #4). */
export const CUSTOMER_LOW_STOCK_BASE = 10;

/**
 * The word for `available` base units: `minLevel` is the home warehouse's minimum (null = none
 * set), `packBase` the base units of one whole pack (null = no pack).
 */
export function stockWord(
  available: Decimal,
  minLevel: Decimal | null,
  packBase: Decimal | null,
): StockWord {
  if (available.lte(0)) return 'OUT';
  const threshold =
    minLevel !== null && minLevel.gt(0)
      ? minLevel
      : packBase !== null && packBase.gt(0)
        ? packBase
        : null;
  if (threshold !== null) return available.lt(threshold) ? 'LOW' : 'IN';
  return available.lt(CUSTOMER_LOW_STOCK_BASE) ? 'LOW' : 'IN';
}

/**
 * The two apps whose stock the office narrows to chosen warehouses on «Апп → Аппын бараа»
 * (ADR-0173 #1): CUSTOMER is «Bto300», STAFF the staff app.
 */
export const STOCK_APPS = ['CUSTOMER', 'STAFF'] as const;
export type StockApp = (typeof STOCK_APPS)[number];

/**
 * How «Bto300» shows stock (ADR-0173 #2, superseding ADR-0079 #4's "never the number"): WORDS
 * «Байгаа / Цөөхөн үлдсэн / Дууссан», or NUMBER, the available base units beside the word.
 */
export const CUSTOMER_STOCK_DISPLAYS = ['WORDS', 'NUMBER'] as const;
export type CustomerStockDisplay = (typeof CUSTOMER_STOCK_DISPLAYS)[number];

/**
 * Whether an app counts a product's stock (ADR-0173 #1): only the home warehouse's stock is ever
 * shown, and only when that warehouse is one the app's setting ticks; an empty or absent list
 * counts every warehouse. A product the app does not count shows «Дууссан» (0) and cannot be
 * ordered from the app.
 */
export function homeStockCounts(
  homeWarehouseId: number | null,
  counted: readonly number[] | null,
): boolean {
  return (
    homeWarehouseId !== null &&
    (counted === null || counted.length === 0 || counted.includes(homeWarehouseId))
  );
}

/**
 * The live stock stream's events (ADR-0173 #4, `GET …/stock/live`): `ready` once on connect (the
 * client refetches its stock queries, a change between its last read and the connect is not
 * lost), `stock` with the changed products, `resync` when everything may have changed (a
 * setting, a balance rebuild, a lost listener: refetch every stock query), `ping` to keep proxies
 * from closing an idle stream.
 */
export const LIVE_STOCK_EVENTS = ['ready', 'stock', 'resync', 'ping'] as const;
export type LiveStockEvent = (typeof LIVE_STOCK_EVENTS)[number];

/** Seconds between two `ping`s of the live stock stream. */
export const LIVE_STOCK_PING_SECONDS = 20;

/** One product in a staff app `stock` event: what `GET /sales-rep/products` would now say. */
export interface LiveStockStaffItem {
  productId: number;
  /** Base units, a decimal string; "0" when `stockBlocked`. */
  available: string;
  /** The home warehouse is not one the staff app counts (ADR-0173 #1). */
  stockBlocked: boolean;
}

/**
 * One product in a «Bto300» `stock` event: the word always, the number only when the display is
 * NUMBER; with WORDS a customer token never receives a number (ADR-0173 #2).
 */
export interface LiveStockCustomerItem {
  productId: number;
  stock: StockWord;
  available?: string;
}

/** The `data` of a `stock` event. */
export interface LiveStockPayload<T extends LiveStockStaffItem | LiveStockCustomerItem> {
  items: T[];
}

/**
 * An order's progress in the customer's words (ADR-0079 #6): PENDING «Хүлээгдэж буй» until the
 * office confirms, CONFIRMED «Батлагдсан», PREPARING «Бэлтгэж буй», READY «Бэлэн», DELIVERED
 * «Хүргэгдсэн», CANCELLED «Цуцлагдсан».
 */
export const CUSTOMER_ORDER_STATES = [
  'PENDING',
  'CONFIRMED',
  'PREPARING',
  'READY',
  'DELIVERED',
  'CANCELLED',
] as const;
export type CustomerOrderState = (typeof CUSTOMER_ORDER_STATES)[number];

const CUSTOMER_ORDER_STATE_OF: Record<OrderStatus, CustomerOrderState> = {
  DRAFT: 'PENDING',
  SUBMITTED: 'PENDING',
  APPROVAL_PENDING: 'PENDING',
  CONFIRMED: 'CONFIRMED',
  PICKING: 'PREPARING',
  PACKED: 'READY',
  DISPATCHED: 'READY',
  DELIVERY_FAILED: 'READY',
  DELIVERED: 'DELIVERED',
  INVOICED: 'DELIVERED',
  CLOSED: 'DELIVERED',
  CANCELLED: 'CANCELLED',
};

/** Every order status in the customer's words; exactly one word per status. */
export function customerOrderStateOf(status: OrderStatus): CustomerOrderState {
  return CUSTOMER_ORDER_STATE_OF[status];
}

/** The statuses one customer word stands for (the app's order filter). */
export function customerOrderStatusesOf(state: CustomerOrderState): OrderStatus[] {
  return ORDER_STATUSES.filter((status) => CUSTOMER_ORDER_STATE_OF[status] === state);
}

/**
 * The day an app order may ask for (ADR-0079 #5): today, tomorrow, the day after, or another day
 * within this many days of today.
 */
export const CUSTOMER_ORDER_MAX_DAYS = 60;

/** True when `deliveryDate` is today … today + CUSTOMER_ORDER_MAX_DAYS (both `YYYY-MM-DD`). */
export function isCustomerDeliveryDate(deliveryDate: string, today: string): boolean {
  return (
    isIsoDate(deliveryDate) &&
    deliveryDate >= today &&
    deliveryDate <= addDays(today, CUSTOMER_ORDER_MAX_DAYS)
  );
}

/** Orders one page of the store's history carries at most (the app asks for 30, «Нүүр» for 2). */
export const CUSTOMER_ORDER_PAGE_MAX = 50;

/** Products a section of «Bto300»'s home carries at most (ADR-0092 #1); its chevron opens all. */
export const HOME_SECTION_SIZE = 10;

/** «Сүүлд захиалсан бараа»: the store's orders of this many days, today included (ADR-0092 #4). */
export const RECENT_ORDER_DAYS = 90;

/**
 * The home's product sections (ADR-0092 #1, ADR-0093): RECENT, PROMOTIONS, the shown SEGMENTs in
 * their order, DISCOUNTS, NEW and FAVOURITES, always in that order; DEALS (promotions and
 * discounts together) is a category page's «Хямдралтай бараа» and the shop's chip.
 */
export const HOME_SECTION_KINDS = [
  'RECENT',
  'PROMOTIONS',
  'SEGMENT',
  'DISCOUNTS',
  'NEW',
  'FAVOURITES',
  'DEALS',
] as const;
export type HomeSectionKind = (typeof HOME_SECTION_KINDS)[number];

/**
 * The fixed home sections the office may switch off on «Апп → Нүүр» (ADR-0127 #3); RECENT and
 * FAVOURITES are a store's own and always shown, the segments are chosen one by one.
 */
export const HOME_TOGGLE_KINDS = ['PROMOTIONS', 'DISCOUNTS', 'NEW'] as const;
export type HomeToggleKind = (typeof HOME_TOGGLE_KINDS)[number];

/** The apps' settings (ADR-0127): the name and the colour the apps may show, the minimum order. */
/** A setting of which products the staff app shows whom (ADR-0164). */
export const STAFF_ASSORTMENT_LIMITS = {
  maxTitle: 120,
  /** More would not be a setting anyone could read. */
  maxSegments: 50,
  maxUsers: 500,
} as const;

export const APP_SETTINGS_LIMITS = {
  /** The app's display name. */
  maxAppName: 40,
  /** A CSS hex colour, #RRGGBB. */
  colorPattern: /^#[0-9a-fA-F]{6}$/,
  /** Warehouses one app may count (ADR-0173 #1); more would be every warehouse anyway. */
  maxStockWarehouses: 100,
} as const;

/** A section's key in the routes: `recent`, …, or `segment-<id>`. */
export type HomeSectionKey =
  | { kind: Exclude<HomeSectionKind, 'SEGMENT'> }
  | {
      kind: 'SEGMENT';
      segmentId: number;
    };

export function homeSectionKey(key: HomeSectionKey): string {
  return key.kind === 'SEGMENT' ? `segment-${key.segmentId}` : key.kind.toLowerCase();
}

/** The section a route's key names, or null. */
export function parseHomeSectionKey(value: string): HomeSectionKey | null {
  const segment = /^segment-([1-9][0-9]{0,14})$/.exec(value);
  if (segment?.[1]) return { kind: 'SEGMENT', segmentId: Number.parseInt(segment[1], 10) };
  const kind = value.toUpperCase();
  return kind !== 'SEGMENT' && (HOME_SECTION_KINDS as readonly string[]).includes(kind)
    ? { kind: kind as Exclude<HomeSectionKind, 'SEGMENT'> }
    : null;
}

/**
 * A section's full list orders (ADR-0092 #7): DEFAULT, the home row's own order (the most ordered,
 * the biggest discount, the newest, the latest ♡); DEAL, the biggest discount first; NEW; the
 * price either way. «Дууссан» products always come last.
 */
export const HOME_SECTION_SORTS = ['DEFAULT', 'DEAL', 'NEW', 'PRICE_ASC', 'PRICE_DESC'] as const;
export type HomeSectionSort = (typeof HOME_SECTION_SORTS)[number];

/** What a banner of the home opens (ADR-0092 #5): nothing, a segment's list, a category, a product. */
export const BANNER_LINK_KINDS = ['NONE', 'SEGMENT', 'CATEGORY', 'PRODUCT'] as const;
export type BannerLinkKind = (typeof BANNER_LINK_KINDS)[number];

/** A banner's title (its alt text) is 1–80 characters. */
export const BANNER_TITLE_MAX = 80;

/** A banner relative to today: not started, shown, past its last day, or archived. */
export const BANNER_STATES = ['SCHEDULED', 'RUNNING', 'ENDED', 'ARCHIVED'] as const;
export type BannerState = (typeof BANNER_STATES)[number];

/** `validTo` is exclusive, like notices and discount programs (YYYY-MM-DD). */
export function bannerState(
  banner: { validFrom: string; validTo: string | null; archived: boolean },
  today: string,
): BannerState {
  if (banner.archived) return 'ARCHIVED';
  if (banner.validFrom > today) return 'SCHEDULED';
  if (banner.validTo !== null && banner.validTo <= today) return 'ENDED';
  return 'RUNNING';
}

export interface OrderHeaderInput {
  fulfilment: Fulfilment;
  deliveryDate: string;
  addressId: number | null;
  contactPhone: string | null;
}

export type OrderHeaderIssue =
  | { path: 'deliveryDate'; code: 'isDate' | 'notPast' }
  | { path: 'addressId'; code: 'required' }
  | { path: 'contactPhone'; code: 'phone' };

/**
 * What is wrong with an order header: a delivery date that is not a date, a delivery's date that
 * lies in the past, a delivery without an address, a contact phone that is not a Mongolian mobile
 * number. A pickup has no delivery date to keep: its stored date is never refused as past
 * (owner 2026-11-27), so a pickup draft of an earlier day still submits.
 */
export function orderHeaderIssues(
  input: OrderHeaderInput,
  today: string = businessDate(),
): OrderHeaderIssue[] {
  const issues: OrderHeaderIssue[] = [];
  if (!isIsoDate(input.deliveryDate)) issues.push({ path: 'deliveryDate', code: 'isDate' });
  else if (input.fulfilment === 'DELIVERY' && input.deliveryDate < today) {
    issues.push({ path: 'deliveryDate', code: 'notPast' });
  }
  if (input.fulfilment === 'DELIVERY' && input.addressId === null) {
    issues.push({ path: 'addressId', code: 'required' });
  }
  if (input.contactPhone !== null && normalizeMnPhone(input.contactPhone) === null) {
    issues.push({ path: 'contactPhone', code: 'phone' });
  }
  return issues;
}

/** What a rep's visit to a store came to (ADR-0183; money taken left it with ADR-0389). */
export const VISIT_RESULTS = ['ORDERED', 'NO_ORDER', 'CLOSED'] as const;
export type VisitResult = (typeof VISIT_RESULTS)[number];

/** The days of a rep's weekly round, ISO: 1 = Monday … 7 = Sunday. */
export const WEEKDAYS: readonly number[] = [1, 2, 3, 4, 5, 6, 7];

/** Stores one weekday of a rep's round may name. */
export const VISIT_PLAN_MAX = 200;

export const VISIT_NOTE_MAX = 500;

/** The ISO weekday (1 = Monday … 7 = Sunday) of a business date `YYYY-MM-DD`. */
export function isoWeekdayOf(date: string): number {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

// The wholesale documents' templates (ADR-0143).
export * from './document-template';
export * from './movement-groups';
