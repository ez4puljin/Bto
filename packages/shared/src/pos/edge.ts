import { Decimal } from '../money';
import {
  type DiscountEffect,
  type DiscountMeasure,
  type DiscountScope,
  type PriceBasis,
  type PriceAdjust,
  type PriceRounding,
  type LocationPriceSettings,
  type StepRule,
  type QuoteLineInput,
  type QuoteProduct,
  type QuoteProgram,
  type QuoteResult,
} from '../pricing';
import type { EbarimtTaxType } from '../mn';
import type { ReceiptLayout, SnapshotReceiptTemplate } from './receipt-template';
import type {
  EbarimtStatus,
  PosEventKind,
  ReceiptType,
  SaleKind,
  SyncResult,
  TenderKind,
  CardAttemptKind,
  CardAttemptSource,
  CardAttemptStatus,
  CardTerminal,
  PaymentHandover,
  QpayInvoiceStatus,
  VoidReason,
} from './index';
import type { LoyaltyMemberStatus } from './loyalty';
import type { VoucherEffect, VoucherKind, VoucherRefusal } from './vouchers';

/*
 * The store edge (ADR-0063, ADR-0067): what crosses the wire between the centre, the edge and the
 * kiosk. Money, quantities and factors travel as strings (NUMERIC), dates as ISO strings. The
 * centre's DTOs validate the sync documents; the edge and the kiosk share these shapes.
 */

// ---------------------------------------------------------------- edge → centre (sync)

export interface SaleDocLineWire {
  /** Explicit approved expiry source; absence means ordinary stock. */
  expiryBarcode?: string | null;
  lineNo: number;
  productId: number;
  productUnitId: number;
  qty: string;
  factorSnapshot: string;
  basis: PriceBasis;
  listPrice: string;
  unitPrice: string;
  discountAmount: string;
  subtotal: string;
  total: string;
  vatRatePct: string;
  vatAmount: string;
  cityTaxAmount?: string;
  cityTaxRatePct?: string;
  applied: unknown[];
  refundsLineNo: number | null;
  damaged: boolean;
}

export interface TenderWire {
  kind: TenderKind;
  /** ADR-0111: the admin's payment type the cashier chose and its name; absent on older edges. */
  paymentTypeId?: number | null;
  paymentTypeName?: string | null;
  amount: string;
  tendered: string | null;
  terminalId: string | null;
  rrn: string | null;
  maskedPan: string | null;
  /** A VOUCHER tender's code (ADR-0110); absent or null otherwise. */
  voucherCode?: string | null;
  /** ADR-0290: the paid QPay invoice (its client id) a QPay type's TRANSFER tender is. */
  qpayClientId?: string | null;
}

/**
 * A code a till took on a sale (ADR-0110): a coupon's discount (inside the lines' discounts) or a
 * partner voucher's payment (its VOUCHER tender), with the face value the partner is billed.
 */
export interface SaleVoucherWire {
  voucherId: number;
  code: string;
  kind: VoucherKind;
  /** A partner voucher's face value; a coupon's value as printed (percent or tugriks). */
  face: string;
  /** What it took off (a coupon) or paid (a partner voucher). */
  amount: string;
}

/**
 * A bonus card member's part of a sale or a return (ADR-0112). On a SALE: the money base it earned
 * on, the tier's percent, the points earned and spent (its POINTS tender); `spendDelta` = the base.
 * On a RETURN: the points given back (its POINTS tender), the earned points taken back, and
 * `spendDelta` = minus the money returned. `earned` / `spent` are 0 on a return.
 */
export interface SaleLoyaltyWire {
  memberId: number;
  earnBase: string;
  percent: string;
  earned: string;
  spent: string;
  givenBack: string;
  clawback: string;
  spendDelta: string;
}

export interface EbarimtFactsWire {
  status: EbarimtStatus;
  ddtd: string | null;
  posapiDate: string | null;
  billIdSuffix: string | null;
  inactiveId: string | null;
}

export interface SaleDocWire {
  clientId: string;
  kind: SaleKind;
  tillCode: string;
  shiftClientId: string;
  cashierUserId: number;
  approvedByUserId: number | null;
  number: string;
  soldAt: string;
  receiptType: ReceiptType;
  customerTin: string | null;
  customerName: string | null;
  consumerNo: string | null;
  refundsSaleClientId: string | null;
  /**
   * The registered customer a CREDIT tender charges (ADR-0109); null without credit. Absent from an
   * edge older than ADR-0109.
   */
  customerId?: number | null;
  /** The coupons and partner vouchers the till took (ADR-0110); absent from an older edge. */
  vouchers?: SaleVoucherWire[];
  /** The bonus card member's points (ADR-0112); absent or null without a member. */
  loyalty?: SaleLoyaltyWire | null;
  lines: SaleDocLineWire[];
  tenders: TenderWire[];
  subtotal: string;
  discountTotal: string;
  total: string;
  vatTotal: string;
  note: string | null;
  snapshotVersion: string | null;
  ebarimt: EbarimtFactsWire | null;
}

export interface ShiftOpenDocWire {
  clientId: string;
  tillCode: string;
  cashierUserId: number;
  number: string;
  openedAt: string;
  openingFloat: string;
}

export interface ShiftCloseDocWire {
  clientId: string;
  closedAt: string;
  countedCash: string;
  floatKept: string;
  note: string | null;
  /**
   * Owner 2026-12-12 (ADR-0346): the system closed the shift at the end of its day, nobody counted
   * the drawer; the counts above are zero and mean nothing, the cash handed in is typed later.
   */
  autoClosed?: boolean;
}

export interface TillBoundDocWire {
  tillCode: string;
  deviceTokenHash: string;
  userAgent: string | null;
  boundByUserId: number | null;
  boundAt: string;
}

export interface VoidLineWire {
  productId: number;
  productUnitId: number;
  qty: string;
  unitPrice: string;
  total: string;
}

/** Goods taken off a cart before payment, with the supervisor who approved it (ADR-0104). */
export interface VoidDocWire {
  clientId: string;
  tillCode: string;
  /** Null when no shift was open on the till (a parked basket cancelled between shifts). */
  shiftClientId: string | null;
  cashierUserId: number;
  approvedByUserId: number | null;
  voidedAt: string;
  reason: VoidReason;
  lines: VoidLineWire[];
  total: string;
}

/** The till's banknote count for its day summary (ADR-0111): kept, never posted. */
export interface DayCountDocWire {
  clientId: string;
  tillCode: string;
  /** The Ulaanbaatar business day it counts. */
  day: string;
  cashierUserId: number;
  counts: { note: number; count: number }[];
  total: string;
  countedAt: string;
}

/** What the edge learnt of a sale's (or a return's) receipt after it replayed it (ADR-0065). */
export interface ReceiptStatusDocWire {
  saleClientId: string;
  ebarimt: EbarimtFactsWire;
}

/** One document of `POST /api/v1/pos/sync/events`, in the shape of the centre's SyncEventDto. */
export type SyncEventWire =
  | { kind: 'SALE' | 'RETURN'; clientId: string; sale: SaleDocWire }
  | { kind: 'VOID'; clientId: string; voided: VoidDocWire }
  | { kind: 'SHIFT_OPENED'; clientId: string; shiftOpened: ShiftOpenDocWire }
  | { kind: 'SHIFT_CLOSED'; clientId: string; shiftClosed: ShiftCloseDocWire }
  | { kind: 'TILL_BOUND'; clientId: string; tillBound: TillBoundDocWire }
  | { kind: 'RECEIPT_STATUS'; clientId: string; receiptStatus: ReceiptStatusDocWire }
  | { kind: 'DAY_COUNT'; clientId: string; dayCount: DayCountDocWire };

export interface SyncOutcomeWire {
  clientId: string;
  kind: PosEventKind;
  status: SyncResult;
  id: number | null;
  number: string | null;
  code: string | null;
  params: Record<string, unknown> | null;
}

export interface SyncResponseWire {
  results: SyncOutcomeWire[];
  serverTime: string;
}

/** The store PosAPI as the edge last read it (`GET /rest/info`, ADR-0065); never a credential. */
export interface PosapiInfoWire {
  version: string | null;
  /** `lastSentDate` verbatim (when PosAPI last sent its receipts to the tax office). */
  lastSentDate: string | null;
  leftLotteries: number | null;
  checkedAt: string;
  /** Why the last read failed; null when it answered. */
  error: string | null;
}

export interface HeartbeatWire {
  appVersion: string | null;
  backlog: number;
  clockSkewMs: number | null;
  snapshotVersion: string | null;
  /** Absent from an edge older than ADR-0065 or one on the fake provider. */
  posapi?: PosapiInfoWire | null;
}

// ---------------------------------------------------------------- centre → edge (snapshot)

export interface SnapshotUnit {
  unitId: number;
  uomId: number;
  uomName: string;
  factor: string;
  isBase: boolean;
  /** Barcode lookup keys (`classify(code).lookupKey` of @tugeel/shared/gtin). */
  barcodes: string[];
  /** The barcodes as printed, for the till's search rows and price check (ADR-0104); absent in older snapshots. */
  codes?: string[];
}

export interface SnapshotProduct {
  id: number;
  sku: string;
  name: string;
  categoryId: number;
  /** VAT the company charges on it today (0 for an exempt product or a non-payer). */
  vatRatePct: string;
  cityTaxRatePct?: string;
  /** The e-Barimt tax type (the catalog's `vat_type`); absent in a snapshot older than ADR-0065. */
  vatType?: EbarimtTaxType;
  taxProductCode?: string | null;
  /** The product's classification code, else its nearest category's default (ADR-0065). */
  classificationCode?: string | null;
  units: SnapshotUnit[];
  /** Null without price terms or a profile version today: the till cannot sell it. */
  terms: { warehousePrice: string; wholeUomId: number | null; profileId: number } | null;
}

export interface SnapshotProfile {
  id: number;
  looseMarkupPct: string;
  retailMarkupPct: string;
  retailBulkMinQty: string | null;
  retailBulkMarkupPct: string | null;
  rounding: PriceRounding;
  /** ADR-0207: present only when a profile uses them, so other snapshots keep their version. */
  retailMarkupAmount?: string;
  retailBulkDiscountPct?: string;
  retailRounding?: PriceRounding;
  retailBulkRounding?: PriceRounding;
}

export interface SnapshotProgram {
  id: number;
  name: string;
  scope: DiscountScope;
  measure: DiscountMeasure;
  effect: DiscountEffect;
  productId: number | null;
  productUnitId: number | null;
  categoryIds: number[] | null;
  countUomId: number | null;
  steps: { threshold: string; value: string; rule?: StepRule }[];
  /** ADR-0159: a plan's products, expanded by the centre; absent in older snapshots. */
  productIds?: number[];
  priority?: boolean;
  adjust?: { kind: PriceAdjust; factor: string };
  /** The tills it serves; absent: all of them. */
  tillIds?: number[];
}

export interface SnapshotTill {
  /** Explicit warehouse pricing; absent on legacy/unconfigured tills. */
  locationPricing?: LocationPriceSettings | null;
  id: number;
  code: string;
  name: string;
  /** The warehouse the till sells from (ADR-0123, ADR-0137: a store's floor or a warehouse); absent in older snapshots. */
  warehouseId?: number;
  warehouseName?: string | null;
  /** ADR-0124: who may sign in / approve here and what it sells (subtrees expanded); empty or absent: no restriction. */
  cashierUserIds?: number[];
  supervisorUserIds?: number[];
  categoryIds?: number[];
  /** ADR-0141: the receipt templates this POS prints with; null or absent: the default of the kind. */
  saleTemplateId?: number | null;
  returnTemplateId?: number | null;
  status: 'ACTIVE' | 'INACTIVE';
  /** sha-256 of `${id}:${code}` of the one-time pairing code the admin issued (S1). */
  pairingCodeHash: string | null;
  pairingExpiresAt: string | null;
  /**
   * ADR-0289: the till's own settings, present only when the till overrides the store's value
   * (`settings`); absent: the store's. Resolve with `effectiveTillSettings`.
   */
  returnWindowDays?: number;
  supervisorRequired?: boolean;
  receiptTitle?: string;
  receiptFooter?: string;
  ebarimtDistrictCode?: string;
  ebarimtClassificationCode?: string;
  /**
   * ADR-0289: the payment types (ids of `paymentTypes`, active ones, in their order) the till
   * offers; absent: every type of the snapshot. Resolve with `tillPaymentTypes`.
   */
  paymentTypeIds?: number[];
}

export interface SnapshotCashier {
  userId: number;
  fullName: string;
  status: 'ACTIVE' | 'INACTIVE';
  /** argon2id keyed with POS_PIN_PEPPER; null until the admin sets a PIN. */
  pinHash: string | null;
  /** May approve returns and no-sale drawer openings (`pos.till.supervise`). */
  supervisor: boolean;
  /** «Ахлах касс» (ADR-0294): holds `pos.approval.codes`, so the till's menu shows the void code. */
  approvalCodes?: boolean;
  /** The tills (ids) the cashier works (owner 2026-11-17); empty or absent: every till. */
  tillIds?: number[];
  /** The card photo's public path on the centre (ADR-0144); null or absent: none. */
  photoUrl?: string | null;
}

/** A way to pay the admin offers at the till (ADR-0111), in the order the till lists them. */
export interface SnapshotPaymentType {
  id: number;
  name: string;
  kind: TenderKind;
  /** ADR-0208: the card terminal the till drives for this type; absent or null: keyed by hand. */
  terminal?: CardTerminal | null;
  /** A TRANSFER type: where the cashier hands its money on (owner 2026-12-04); absent: not set. */
  handover?: PaymentHandover | null;
  /**
   * ADR-0290: a QPay type. Its kind is TRANSFER here; the till shows QPay's QR and its tender
   * names the paid invoice (`qpayClientId`). Absent: not QPay.
   */
  qpay?: true;
}

/** A quick button: a product unit the admin put on the till's F7 panel (ADR-0104). */
export interface SnapshotQuickButton {
  productId: number;
  unitId: number;
  label: string | null;
}

export interface SnapshotQuickGroup {
  id: number;
  name: string;
  buttons: SnapshotQuickButton[];
}

export interface PosSnapshot {
  /** Public approved sources only. No acquisition cost, responsible staff or payroll data. */
  expiryOffers?: SnapshotExpiryOffer[];
  version: string;
  generatedAt: string;
  businessDate: string;
  /** ADR-0137: an edge has no warehouse of its own; each till names the one it sells from. */
  node: { id: number; code: string; name: string };
  settings: {
    returnWindowDays: number;
    snapshotIntervalSec: number;
    supervisorRequired: boolean;
    /** ADR-0065: the receipt's heading and closing line, the store's e-Barimt codes. */
    receiptTitle?: string | null;
    receiptFooter?: string | null;
    ebarimtDistrictCode?: string | null;
    ebarimtClassificationCode?: string | null;
  };
  company: { name: string | null; vatPayer: boolean; vatRatePct: string };
  tills: SnapshotTill[];
  cashiers: SnapshotCashier[];
  products: SnapshotProduct[];
  profiles: SnapshotProfile[];
  programs: SnapshotProgram[];
  /** The F7 panel's groups in order; absent in a snapshot taken before ADR-0104. */
  quickGroups?: SnapshotQuickGroup[];
  /** ADR-0111: the active payment types in order; absent in a snapshot taken before it. */
  paymentTypes?: SnapshotPaymentType[];
  /** ADR-0141: the published receipt templates; absent in a snapshot taken before it. */
  receiptTemplates?: SnapshotReceiptTemplate[];
}

export interface SnapshotExpiryOffer {
  id: number;
  itemId: number;
  expiryDate: string;
  barcode: string;
  productId: number;
  productUnitId: number;
  warehouseId: number;
  channel: 'RETAIL' | 'WHOLESALE';
  contextId: number;
  unitPrice: string;
  priceMode?: 'FIXED' | 'ORDINARY';
  buyQty?: string | null;
  freeQty?: string | null;
  qtyAvailable: string;
  startsAt: string;
  stoppedAt: string | null;
}

/**
 * A customer as the till may charge it (ADR-0109): who it is, whether credit is stopped, its limit
 * (null: none set, so unlimited) and its exposure when the feed was built — the net receivable and
 * the confirmed wholesale orders not yet invoiced.
 */
export interface PosCustomerStanding {
  id: number;
  code: string;
  name: string;
  tin: string | null;
  regNo: string | null;
  phone: string | null;
  creditHold: boolean;
  creditLimit: string | null;
  exposure: string;
}

/** The store's customers (`GET /api/v1/pos/sync/customers?since=`), apart from the snapshot. */
export interface PosCustomerFeed {
  version: string;
  generatedAt: string;
  customers: PosCustomerStanding[];
}

export type CustomerFeedResponseWire =
  { changed: true; feed: PosCustomerFeed } | { changed: false; version: string };

/**
 * A code the till may take (ADR-0110): an ISSUED code of an ACTIVE batch not yet past its last
 * day, with its batch's terms and, for a partner voucher, the partner billed.
 */
export interface PosVoucherFacts {
  id: number;
  code: string;
  kind: VoucherKind;
  batchId: number;
  batchNumber: string;
  name: string;
  effect: VoucherEffect;
  value: string;
  validFrom: string;
  validTo: string;
  customerId: number | null;
  customerName: string | null;
}

/** The store's codes (`GET /api/v1/pos/sync/vouchers?since=`), apart from the snapshot. */
export interface PosVoucherFeed {
  version: string;
  generatedAt: string;
  vouchers: PosVoucherFacts[];
}

export type VoucherFeedResponseWire =
  { changed: true; feed: PosVoucherFeed } | { changed: false; version: string };

/** A bonus card tier as the till applies it (ADR-0112). */
export interface PosLoyaltyTierFacts {
  id: number;
  name: string;
  fromAmount: string;
  percent: string;
}

/**
 * A bonus card member as the till knows it (ADR-0112): the PIN's argon2 hash (keyed with the POS
 * pepper, like a cashier's), its version (a new PIN clears the till's lock), the balance and the
 * lifetime spend as the centre counted them when the feed was built.
 */
export interface PosLoyaltyMemberFacts {
  id: number;
  name: string;
  phone: string;
  pinHash: string;
  pinVersion: number;
  status: LoyaltyMemberStatus;
  balance: string;
  lifetime: string;
}

/** The bonus card (`GET /api/v1/pos/sync/loyalty?since=`), apart from the snapshot. */
export interface PosLoyaltyFeed {
  version: string;
  generatedAt: string;
  tiers: PosLoyaltyTierFacts[];
  members: PosLoyaltyMemberFacts[];
}

export type LoyaltyFeedResponseWire =
  { changed: true; feed: PosLoyaltyFeed } | { changed: false; version: string };

/**
 * `POST /api/v1/pos/sync/credit-check`: the centre's answer under the customer lock (ADR-0109 #7),
 * counting what this edge sold on credit and has not replayed yet.
 */
export interface CreditCheckRequestWire {
  customerId: number;
  amount: string;
  pendingOnEdge: string;
}

export interface CreditCheckResponseWire {
  ok: boolean;
  reason: 'HOLD' | 'LIMIT' | 'INACTIVE' | null;
  exposure: string;
  limit: string | null;
  excess: string;
  /**
   * What the customer may still take on credit before this amount (ADR-0408): the limit less the
   * balance on 120101 and what the edge has not replayed; below zero when the limit is passed
   * already, null without a limit. Absent from an older centre.
   */
  available?: string | null;
}

/** `GET /api/v1/pos/snapshot?since=`: the whole snapshot, or only its version when unchanged. */
export type SnapshotResponseWire =
  | { changed: true; snapshot: PosSnapshot }
  | { changed: false; version: string; generatedAt?: string };

/** The pure resolver's context for RETAIL out of a snapshot (the same numbers as the centre). */
export function quoteContextOf(snapshot: PosSnapshot): {
  products: Map<number, QuoteProduct>;
  programs: QuoteProgram[];
} {
  const profiles = new Map(snapshot.profiles.map((profile) => [profile.id, profile]));
  const products = new Map<number, QuoteProduct>();
  for (const product of snapshot.products) {
    const profile = product.terms ? profiles.get(product.terms.profileId) : undefined;
    products.set(product.id, {
      categoryId: product.categoryId,
      units: product.units.map((unit) => ({
        unitId: unit.unitId,
        uomId: unit.uomId,
        factor: new Decimal(unit.factor),
        isBase: unit.isBase,
      })),
      terms:
        product.terms && profile
          ? {
              warehousePrice: new Decimal(product.terms.warehousePrice),
              wholeUomId: product.terms.wholeUomId,
              profile: {
                looseMarkupPct: new Decimal(profile.looseMarkupPct),
                retailMarkupPct: new Decimal(profile.retailMarkupPct),
                retailBulkMinQty:
                  profile.retailBulkMinQty === null ? null : new Decimal(profile.retailBulkMinQty),
                retailBulkMarkupPct:
                  profile.retailBulkMarkupPct === null
                    ? null
                    : new Decimal(profile.retailBulkMarkupPct),
                rounding: profile.rounding,
                retailMarkupAmount: new Decimal(profile.retailMarkupAmount ?? 0),
                retailBulkDiscountPct:
                  profile.retailBulkDiscountPct === undefined
                    ? null
                    : new Decimal(profile.retailBulkDiscountPct),
                retailRounding: profile.retailRounding ?? null,
                retailBulkRounding: profile.retailBulkRounding ?? null,
              },
            }
          : null,
    });
  }
  const programs: QuoteProgram[] = snapshot.programs.map((program) => ({
    id: program.id,
    name: program.name,
    scope: program.scope,
    measure: program.measure,
    effect: program.effect,
    productId: program.productId,
    productUnitId: program.productUnitId,
    categoryIds: program.categoryIds ? new Set(program.categoryIds) : null,
    countUomId: program.countUomId,
    steps: program.steps.map((step) => ({
      threshold: new Decimal(step.threshold),
      value: new Decimal(step.value),
      ...(step.rule ? { rule: step.rule } : {}),
    })),
    ...(program.productIds ? { productIds: new Set(program.productIds) } : {}),
    ...(program.priority ? { priority: true } : {}),
    ...(program.adjust
      ? { adjust: { kind: program.adjust.kind, factor: new Decimal(program.adjust.factor) } }
      : {}),
    ...(program.tillIds ? { tillIds: program.tillIds } : {}),
  }));
  return { products, programs };
}

/**
 * A priced cart as sale document lines (the test till's `priceLines` twin): one line per priced
 * part, the VAT of each line out of its total at the product's rate.
 */
export function saleDocLinesOf(
  inputs: readonly QuoteLineInput[],
  result: QuoteResult,
  units: ReadonlyMap<number, { factor: string }>,
  vatRateOf: (productId: number) => Decimal,
  lineVat: (total: Decimal, ratePct: Decimal) => Decimal,
  expiryBarcodes: readonly (string | null | undefined)[] = [],
): SaleDocLineWire[] {
  const lines: SaleDocLineWire[] = [];
  inputs.forEach((input, index) => {
    const line = result.lines[index];
    if (!line?.priced) return;
    const rate = vatRateOf(input.productId);
    for (const part of line.parts) {
      lines.push({
        ...(expiryBarcodes[index] ? { expiryBarcode: expiryBarcodes[index] } : {}),
        lineNo: lines.length + 1,
        productId: input.productId,
        productUnitId: part.unitId,
        qty: part.qty.toFixed(3),
        factorSnapshot: new Decimal(units.get(part.unitId)?.factor ?? '1').toFixed(6),
        basis: part.basis,
        listPrice: part.listPrice.toFixed(2),
        unitPrice: part.unitPrice.toFixed(2),
        discountAmount: part.discountAmount.toFixed(2),
        subtotal: part.subtotal.toFixed(2),
        total: part.total.toFixed(2),
        vatRatePct: rate.toFixed(2),
        vatAmount: lineVat(part.total, rate).toFixed(2),
        applied: JSON.parse(JSON.stringify(part.applied)) as unknown[],
        refundsLineNo: null,
        damaged: false,
      });
    }
  });
  return lines;
}

// ---------------------------------------------------------------- kiosk ↔ edge (`/edge/v1`)

/** Where the kiosk finds its edge: the same origin, under this prefix (Caddy or Vite proxies it). */
export const EDGE_API_PREFIX = '/edge/v1';
/** The bound browser's credential, kept in its localStorage after pairing. */
export const EDGE_DEVICE_HEADER = 'x-bto-device';

export interface EdgeHealth {
  status: 'ok';
  version: string;
  node: { code: string; name: string } | null;
  snapshot: { version: string | null; pulledAt: string | null; products: number };
  central: { reachable: boolean; lastPullAt: string | null; lastPushAt: string | null };
  outbox: { pending: number; rejected: number };
  /** ADR-0065: the provider and how many receipts wait to be printed or checked on this edge. */
  ebarimt?: EdgeEbarimtSummary;
}

export interface EdgeEbarimtSummary {
  provider: 'fake' | 'posapi';
  /** Issued late (PosAPI was away) and not printed yet. */
  ready: number;
  /** Waiting for PosAPI, failed or unanswered: a supervisor looks at them. */
  attention: number;
}

/**
 * ADR-0136: whether this edge knows its centre. `env`: linked by `deploy/edge/.env` (the token
 * and the PIN key typed there); `code`: linked from the kiosk with an admin's code.
 */
export interface EdgeLinkState {
  linked: boolean;
  source: 'env' | 'code' | null;
  centralUrl: string | null;
  nodeCode: string | null;
  nodeName: string | null;
  linkedAt: string | null;
  /** The centre refused the token (a new one was issued): the kiosk may link again. */
  rejected: boolean;
}

export interface EdgeLinkRequest {
  centralUrl: string;
  nodeCode: string;
  linkCode: string;
}

/** ADR-0138: an active POS the kiosk's start page offers, opened at its own address. */
export interface EdgeTillChoice {
  code: string;
  name: string;
}

export interface EdgePairRequest {
  tillCode: string;
  pairingCode: string;
}

export interface EdgePairResponse {
  deviceToken: string;
  till: { code: string; name: string };
}

export interface EdgeDeviceInfo {
  till: { code: string; name: string };
  /** `photo`: the edge serves the card photo at `cashiers/:userId/photo` (owner 2026-11-17). */
  cashiers: { userId: number; fullName: string; photo?: boolean }[];
  companyName: string | null;
}

export interface EdgeLoginRequest {
  userId: number;
  pin: string;
}

export interface EdgeCashier {
  userId: number;
  fullName: string;
  supervisor: boolean;
  /** ADR-0294: the till's menu shows this cashier their one-minute void code. */
  approvalCodes?: boolean;
}

/** ADR-0294: a senior cashier's one-minute void code (ADR-0270), shown on the till's menu. */
export interface EdgeApprovalCode {
  code: string;
  expiresAt: string;
  serverTime: string;
}

export interface EdgeLoginResponse {
  token: string;
  expiresAt: string;
  cashier: EdgeCashier;
}

export interface EdgeShiftSummary {
  clientId: string;
  number: string;
  status: 'OPEN' | 'CLOSED';
  openedAt: string;
  cashierName: string;
  openingFloat: string;
  salesCount: number;
  /** Sales with a credit part (owner 2026-12-04); absent on older edges. */
  creditCount?: number;
  cashSales: string;
  cardSales: string;
  /** The sales' total and VAT, returns not netted. */
  total: string;
  vatTotal: string;
  returnsCount: number;
  /** Returns are refunded in cash (owner 2026-10-23, ADR-0104), a credit sale's off its debt first. */
  cashRefunds: string;
  /** ADR-0109: sold on credit, and taken back off customers' debts; absent on older edges. */
  creditSales?: string;
  creditRefunds?: string;
  /** ADR-0110: paid by partner vouchers; absent on older edges. */
  voucherSales?: string;
  /** ADR-0112: paid with bonus points, and given back as points; absent on older edges. */
  pointsSales?: string;
  pointsRefunds?: string;
  /** ADR-0111: bank transfers; and every payment type's sales less refunds, in the till's order. */
  transferSales?: string;
  payments?: EdgePaymentTotal[];
  expectedCash: string;
  closedAt: string | null;
  countedCash: string | null;
  floatKept: string | null;
  variance: string | null;
}

export interface EdgeSession {
  /** ADR-0142: `id` makes the receipt's barcode; absent from an older edge. */
  till: { id?: number; code: string; name: string };
  cashier: EdgeCashier;
  shift: EdgeShiftSummary | null;
  businessDate: string;
  companyName: string | null;
  /** Whether a void or a return needs a supervisor's PIN (the till's settings over the store's, ADR-0104, ADR-0289). */
  approvalRequired?: boolean;
  /** ADR-0111: the payment types the till offers, in order; absent from an older edge. */
  paymentTypes?: SnapshotPaymentType[];
  /** ADR-0141: the layouts this POS prints a sale's and a return's receipt with; null: the built-in one. */
  receiptLayouts?: { SALE: ReceiptLayout | null; RETURN: ReceiptLayout | null };
}

export interface EdgeShiftOpenRequest {
  openingFloat: string;
}

export interface EdgeShiftCloseRequest {
  countedCash: string;
  floatKept: string;
  note: string | null;
}

/**
 * From how many base units the supermarket's bulk price applies (ADR-0207) and what one unit of the
 * line or the hit then costs, before any discount program; for display only (owner 2026-11-17).
 * The threshold counts the product's whole base quantity in the cart, every line of it together.
 */
export interface EdgeBulkOffer {
  /** In base units, as the profile says. */
  fromQtyBase: string;
  /** The base unit's name («ш»). */
  baseUom: string;
  /** One unit of the line's or the hit's own unit at the bulk price, whole MNT. */
  bulkPrice: string;
}

export interface EdgeProductUnitHit {
  unitId: number;
  uomName: string;
  factor: string;
  isBase: boolean;
  /** RETAIL price of one unit today; null when the product cannot be sold yet. */
  price: string | null;
  /** Its barcodes as printed. */
  barcodes: string[];
  /** The bulk price from its threshold; null without one (absent from an older edge). */
  bulkOffer?: EdgeBulkOffer | null;
  /**
   * The base unit's offer for its shelf label (owner 2026-12-16): the price before the discount
   * programs (whole MNT), the whole percent off, and the product's N+M; null without one, absent
   * on other units and from an older edge.
   */
  regularPrice?: string | null;
  discountPercent?: string | null;
  bonus?: { n: string; m: string } | null;
}

export interface EdgeProductHit {
  productId: number;
  sku: string;
  name: string;
  units: EdgeProductUnitHit[];
}

/** One F7 button as the till shows it: the product with today's prices, the unit it adds. */
export interface EdgeQuickButton {
  label: string | null;
  unitId: number;
  product: EdgeProductHit;
}

export interface EdgeQuickGroup {
  id: number;
  name: string;
  buttons: EdgeQuickButton[];
}

/** A barcode resolves to a product and the unit the code is printed on. */
export interface EdgeBarcodeHit {
  expiryBarcode?: string;
  product: EdgeProductHit;
  unitId: number;
}

export interface EdgeCartLine {
  expiryBarcode?: string | null;
  productUnitId: number;
  qty: string;
}

export interface EdgeQuoteRequest {
  lines: EdgeCartLine[];
  /** The coupons and partner vouchers scanned, in order (ADR-0110). */
  codes?: string[];
}

/** A code as the till shows it (ADR-0110). */
export interface EdgeVoucher {
  code: string;
  kind: VoucherKind;
  name: string;
  effect: VoucherEffect;
  value: string;
  partnerName: string | null;
  validTo: string;
}

/** A code the till refused, with why. */
export interface EdgeVoucherRefused {
  code: string;
  reason: VoucherRefusal;
}

/** A code on a quote: what a coupon took off or a partner voucher pays. */
export interface EdgeQuotedVoucher extends EdgeVoucher {
  amount: string;
}

export interface EdgeQuotedLine {
  /** Display of physical quantities split between expiry markdowns and ordinary pricing. */
  expiryParts?: {
    clearance: boolean;
    qty: string;
    uomName: string;
    unitPrice: string | null;
    total: string | null;
    bonus: EdgeLineBonus | null;
  }[];
  expiryBarcode?: string | null;
  productId: number;
  productUnitId: number;
  sku: string;
  name: string;
  uomName: string;
  qty: string;
  priced: boolean;
  /** The line's price of one unit after its own discounts; null when not priced. */
  unitPrice: string | null;
  total: string | null;
  discount: string | null;
  /** Set while the line is charged the bulk price: one unit's list prices, to compare on the till. */
  bulk?: { retailPrice: string; bulkPrice: string } | null;
  /**
   * The bulk price from its threshold, below it and at it; null without a bulk tier, off the
   * supermarket price, or when it is not lower (absent from an older edge).
   */
  bulkOffer?: EdgeBulkOffer | null;
  /**
   * The product's N+M program on this line (ADR-0159 #3, owner 2026-11-17), display only: N and M
   * in base units, the line's free and paid quantities in the line's unit (the free units of the
   * product's whole quantity, shared over its lines as the engine shares the cut), what the N+M
   * took off the line, and whether the till enters the line by its paid quantity (`lineBonuses`).
   * Null without one; absent from an older edge.
   */
  bonus?: EdgeLineBonus | null;
}

/** A line's N+M as the edge tells the till and prints it; quantities and amounts as strings. */
export interface EdgeLineBonus {
  n: string;
  m: string;
  freeQty: string;
  paidQty: string;
  freeAmount: string;
  paidEntry: boolean;
}

export interface EdgeQuoteResponse {
  /** Pin payment to the allocation quoted by this edge. */
  quoteKey?: string;
  lines: EdgeQuotedLine[];
  subtotal: string;
  discountTotal: string;
  total: string;
  vatTotal: string;
  /** ADR-0110: the codes taken, what the partner vouchers pay and what is left to pay. */
  vouchers?: EdgeQuotedVoucher[];
  voucherTotal?: string;
  due?: string;
}

export interface EdgeTenderInput {
  kind: TenderKind;
  /** ADR-0111: the payment type chosen; the edge takes the kind from it. */
  paymentTypeId?: number | null;
  amount: string;
  /** Cash handed over; the change is what exceeds the amount. */
  tendered?: string | null;
  terminalId?: string | null;
  rrn?: string | null;
  /**
   * ADR-0208: the approved card charge this tender is (required for a type with a terminal): its
   * amount is the tender's, and a charge pays one sale once.
   */
  cardAttemptId?: string | null;
  /**
   * ADR-0290: the QPay invoice (the client id the kiosk gave it) that paid this tender; required
   * for a QPay type, of exactly its amount, and an invoice pays one sale once.
   */
  qpayClientId?: string | null;
}

/** ADR-0290: the kiosk asks for a QPay invoice of `amount` on a QPay payment type. */
export interface EdgeQpayInvoiceRequest {
  /** A uuid the kiosk draws once per payment attempt: a repeated request answers the same one. */
  clientId: string;
  paymentTypeId: number;
  amount: string;
}

/** ADR-0290: what the edge asks the centre for a till's QPay invoice. */
export interface QpayInvoiceCreateWire {
  clientId: string;
  tillCode: string;
  paymentTypeId: number;
  cashierUserId: number;
  amount: string;
}

/** ADR-0290: one of QPay's links to a bank app for the invoice. */
export interface QpayInvoiceUrl {
  name: string;
  link: string;
  logo: string | null;
}

/**
 * ADR-0290: a till's QPay invoice as the centre keeps it. PAID only from QPay's payment check,
 * never from its callback alone.
 */
export interface QpayInvoiceWire {
  clientId: string;
  tillCode: string;
  paymentTypeId: number;
  amount: string;
  status: QpayInvoiceStatus;
  /** The text the QR code is drawn from; null until QPay made the invoice. */
  qrText: string | null;
  shortUrl: string | null;
  urls: QpayInvoiceUrl[];
  paidAmount: string | null;
  paidAt: string | null;
  checkedAt: string | null;
  createdAt: string;
  /** The sale (its client id) the invoice paid; null until a sale used it. */
  usedBySaleClientId: string | null;
  /** Why QPay did not make the invoice (FAILED): a stable code. */
  errorCode: string | null;
}

/** ADR-0290: the kiosk's view of a QPay invoice (the centre's, through the edge). */
export type EdgeQpayInvoice = QpayInvoiceWire;

/** ADR-0208: the till is about to ask its card terminal for money; written before it does. */
export interface EdgeCardAttemptRequest {
  /** A uuid the kiosk draws once per charge: a repeated request answers the same attempt. */
  id: string;
  /** The payment attempt (the sale's client id) the charge is for. */
  saleClientId: string;
  paymentTypeId: number;
  amount: string;
  /** The terminal as its service named it (`terminal_id`), when the kiosk has asked. */
  terminalId?: string | null;
}

/** ADR-0208: how a charge ended. The terminal's whole answer is kept as it came. */
export interface EdgeCardAttemptResult {
  outcome: 'APPROVED' | 'DECLINED' | 'FAILED';
  source: CardAttemptSource;
  /** The terminal's answer as received (any JSON); null when there was none. */
  response?: unknown;
  message?: string | null;
}

/** ADR-0208: the terminal's settlement with the bank, as the till ran it. */
export interface EdgeCardSettlementRequest {
  id: string;
  terminalId?: string | null;
}

/**
 * ADR-0208: what the terminal said of a charge, read from its kept answers — the fields
 * `getLastTransaction` was seen to send on the real terminal (2026-11-17); each null when absent.
 */
export interface EdgeCardDetails {
  /** The card number as the terminal masks it (`438054XXXXXX5538`); never a whole number. */
  maskedPan: string | null;
  rrn: string | null;
  traceNo: string | null;
  batchNo: string | null;
  /** How the card was read (`Qr`, …) and the terminal's application (`PASS`, …). */
  entryMode: string | null;
  appName: string | null;
}

/** ADR-0208: the terminal's answer to `getLastTransaction` for a charge's reference, as it came. */
export interface EdgeCardLookupRequest {
  response: unknown;
}

/** ADR-0208: a card charge as the till shows it. */
export interface EdgeCardAttempt {
  id: string;
  kind: CardAttemptKind;
  status: CardAttemptStatus;
  /** The reference the terminal is given (`db_ref_no`): 14 digits, never one Erxes sends. */
  refNo: string;
  saleClientId: string | null;
  paymentTypeId: number | null;
  amount: string;
  cashierName: string;
  /**
   * The terminal it was sent to, as `get-status-info` named it; null when the terminal named none.
   * A till (POS) may have several PCs, each with its own terminal: each PC deals only with its own.
   */
  terminalId?: string | null;
  createdAt: string;
  /** The sale that used it; null while it pays nothing yet. */
  usedAt: string | null;
  source: CardAttemptSource | null;
  message: string | null;
  /** The terminal's facts of the charge, when one of its answers holds them. */
  details?: EdgeCardDetails | null;
  /** The receipt number of the sale it paid (the day's list only). */
  saleNumber?: string | null;
}

export interface EdgeSaleRequest {
  quoteKey?: string;
  /** A uuid the kiosk draws once per sale: a repeated request returns the same receipt. */
  clientId: string;
  lines: EdgeCartLine[];
  tenders: EdgeTenderInput[];
  /** A company's receipt (B2B, ADR-0065): its TIN as the lookup answered; absent for a citizen. */
  buyer?: { tin: string } | null;
  /**
   * The receipt the cashier chose (ADR-0109): «Хувь хүн» B2C or «Байгууллага» B2B (which needs the
   * buyer). Absent from an older kiosk: B2B when a buyer is given. Ignored for a sale with credit,
   * which gets no e-Barimt.
   */
  receiptType?: ReceiptType;
  /** The registered customer a CREDIT tender charges (required with one). */
  customerId?: number | null;
  /** @deprecated Ignored since ADR-0408: a passed limit is refused offline too. */
  acceptOverLimit?: boolean;
  /**
   * The coupons and partner vouchers scanned, in order (ADR-0110). The edge derives the vouchers'
   * tenders; the kiosk's tenders make what is left (the quote's `due`).
   */
  codes?: string[];
  /** A supervisor's PIN, once for the sale's codes (required with codes). */
  voucherApproval?: EdgeApproval | null;
  /**
   * The bonus card member (ADR-0112), found by phone; `pin` is the member's own PIN, required when
   * a POINTS tender spends points.
   */
  member?: { id: number; pin?: string | null } | null;
}

/** A bonus card member as the till shows it (ADR-0112), from the edge's feed and its own sales. */
export interface EdgeMember {
  id: number;
  name: string;
  /** The phone with its middle digits hidden. */
  phone: string;
  status: LoyaltyMemberStatus;
  /** The points this edge may spend: the centre's balance and this edge's sales not yet counted. */
  balance: string;
  lifetime: string;
  tier: { name: string; percent: string } | null;
  nextTier: { name: string; percent: string; fromAmount: string; left: string } | null;
}

export interface EdgeMemberPinRequest {
  pin: string;
}

/** A customer the till may sell to on credit (ADR-0109), from the edge's feed. */
export interface EdgeCustomer {
  id: number;
  code: string;
  name: string;
  tin: string | null;
  phone: string | null;
  creditHold: boolean;
  creditLimit: string | null;
  /**
   * What may still be taken on credit (ADR-0408): the limit less the balance on 120101 and this
   * edge's credit not counted there yet; below zero when it is passed, null without a limit.
   */
  available: string | null;
  /** `GET /customers/:id`: the centre answered just now; false: from the last feed (offline). */
  live?: boolean;
}

/**
 * An approval typed at the till: a supervisor's PIN (ADR-0104), or — for taking goods off a cart —
 * the one-minute code a head cashier or a floor organizer shows on their screen (ADR-0270), which
 * the centre takes once and names its owner as the approver.
 */
export interface EdgeApproval {
  supervisorUserId?: number;
  pin?: string;
  /** ADR-0270: the approval code in place of the supervisor and the PIN. */
  code?: string;
  /**
   * Owner 2026-12-08: a request a senior cashier approved with one press on their own till, in
   * place of reading out the code.
   */
  requestId?: string;
}

/** Owner 2026-12-08: what a till asks the senior cashiers' tills to approve. */
export interface EdgeApprovalAsk {
  purpose: VoidReason;
  items: { name: string; qty: string; uomName: string }[];
}

export type EdgeApprovalAskStatus = 'PENDING' | 'APPROVED' | 'DECLINED' | 'USED' | 'EXPIRED';

/** An approval request as the asking till and the senior cashiers' tills see it. */
export interface EdgeApprovalAskView extends EdgeApprovalAsk {
  id: string;
  tillCode: string;
  cashierName: string;
  createdAt: string;
  status: EdgeApprovalAskStatus;
  approverName: string | null;
}

/** Who approved: the PIN's supervisor or the code's owner. */
export interface EdgeApprover {
  userId: number;
  fullName: string;
}

/** ADR-0270: the edge hands a typed approval code to the centre, which takes it once. */
export interface ApprovalCodeConsumeWire {
  code: string;
  tillCode: string;
  /** What the code approves: a void's reason. */
  purpose: string;
}

export interface ApprovalCodeConsumedWire {
  userId: number;
  fullName: string;
}

/** ADR-0294: the edge asks the centre for a senior cashier's code in force, for the till's menu. */
export interface ApprovalCodeIssueWire {
  userId: number;
}

export type ApprovalCodeIssuedWire = EdgeApprovalCode;

/** ADR-0360: the signed-in cashier's own new PIN, the old one typed again first. */
export interface EdgePinChangeRequest {
  oldPin: string;
  newPin: string;
}

/**
 * ADR-0360: the PIN is changed at the centre. `live` is false when the edge could not fetch the
 * new snapshot at once: the new PIN then signs in here after its next pull (the old one until then).
 */
export interface EdgePinChangeResponse {
  pinSetAt: string;
  live: boolean;
}

/** ADR-0360: what the edge asks the centre, after it checked the old PIN itself. */
export interface CashierPinChangeWire {
  userId: number;
  oldPin: string;
  newPin: string;
  tillCode: string;
}

export interface CashierPinChangedWire {
  pinSetAt: string;
}

export interface EdgeSupervisor {
  userId: number;
  fullName: string;
}

export interface EdgeVoidRequest {
  clientId: string;
  reason: VoidReason;
  /** What leaves the cart: the removed line, or the part a lower quantity takes off. */
  lines: EdgeCartLine[];
  /** Required while the till's settings (else the store's, ADR-0289) ask for a supervisor. */
  approval: EdgeApproval | null;
}

export interface EdgeVoidResponse {
  clientId: string;
  approvedByName: string | null;
}

/** A cart set aside on its till (ADR-0104): resumed there, at that day's prices. */
export interface EdgeParkedBasket {
  clientId: string;
  tillCode: string;
  cashierName: string;
  parkedAt: string;
  lines: EdgeCartLine[];
  itemCount: number;
  /** What the cart came to when it was parked; the resume prices it again. */
  total: string;
  /** The first products' names, to tell the baskets apart. */
  preview: string;
}

export interface EdgeParkRequest {
  clientId: string;
  lines: EdgeCartLine[];
}

export interface EdgeDiscardParkedRequest {
  approval: EdgeApproval | null;
}

export interface EdgeReturnableLine {
  expiryBarcode?: string | null;
  lineNo: number;
  productId: number;
  productUnitId: number;
  name: string;
  uomName: string;
  qty: string;
  unitPrice: string;
  total: string;
  /** What is left to take back after earlier returns of this sale. */
  returnable: string;
}

/** A sale found by its receipt number for a return at the till. */
export interface EdgeReturnSale {
  clientId: string;
  number: string;
  soldAt: string;
  soldDay: string;
  tillCode: string;
  total: string;
  windowDays: number;
  withinWindow: boolean;
  /** ADR-0109: a sale with credit — its customer and the credit not yet taken back. */
  credit?: { customerName: string; left: string } | null;
  /** ADR-0110: a sale paid partly by vouchers gives back at most this (its cash and card left). */
  refundable?: string | null;
  /** ADR-0112: a bonus card sale — its member and the points it spent and earned. */
  loyalty?: { memberName: string; spent: string; earned: string } | null;
  lines: EdgeReturnableLine[];
}

export interface EdgeReturnLineInput {
  refundsLineNo: number;
  qty: string;
  damaged: boolean;
}

export interface EdgeReturnRequest {
  clientId: string;
  refundsSaleClientId: string;
  lines: EdgeReturnLineInput[];
  approval: EdgeApproval | null;
}

export interface EdgeReceiptLine {
  expiryBarcode?: string | null;
  name: string;
  uomName: string;
  qty: string;
  unitPrice: string;
  total: string;
  /**
   * A sale's line: from how many base units the bulk price applies, as the quote showed it, and
   * whether the line was charged it; printed for the customer (owner 2026-11-17). Display only:
   * it prices nothing. Null without an offer; absent on a return and on older receipts.
   */
  bulkOffer?: EdgeReceiptBulkOffer | null;
  /**
   * A sale's line of a product with an N+M (owner 2026-11-17): the goods line prints the paid
   * quantity and the free quantity is listed under «УРАМШУУЛАЛ» at the unit price, for what the
   * N+M took off (`freeAmount`). Display only; null without one; absent on a return and on older
   * receipts.
   */
  bonus?: Omit<EdgeLineBonus, 'paidEntry'> | null;
}

/** The quote's bulk offer of a receipt line (ADR-0207) and whether the line was charged it. */
export interface EdgeReceiptBulkOffer extends EdgeBulkOffer {
  /** The line was charged the bulk price (basis RETAIL_BULK). */
  atBulk: boolean;
}

export interface EdgeReceipt {
  clientId: string;
  /** A RETURN pays the total back in cash. Absent on receipts stored before ADR-0104. */
  kind?: SaleKind;
  /** The sale a return takes goods back from. */
  refundsNumber?: string | null;
  number: string;
  soldAt: string;
  tillCode: string;
  cashierName: string;
  companyName: string | null;
  lines: EdgeReceiptLine[];
  subtotal: string;
  discountTotal: string;
  total: string;
  cityTaxTotal?: string;
  vatTotal: string;
  /**
   * A sale's N+M (owner 2026-11-17): the sum of its lines' `bonus.freeAmount`, inside
   * `discountTotal`; printed as «УРАМШУУЛАЛ» and left out of «Хөнгөлөлт». Set on every sale made
   * since ("0.00" without one), which also prints «НИЙТ ДҮН: N төрөл»; absent on a return and on
   * older receipts, which print as before.
   */
  promotionTotal?: string;
  tenders: {
    kind: TenderKind;
    amount: string;
    tendered: string | null;
    /** ADR-0111: the payment type's name as printed; absent on older receipts. */
    name?: string | null;
  }[];
  change: string;
  /** ADR-0110: the coupons and partner vouchers taken (amount = what each took off or paid). */
  vouchers?: { code: string; kind: VoucherKind; name: string; amount: string }[];
  /**
   * ADR-0112: the bonus card — the member, the tier the sale earned at, the points earned, spent,
   * given back and taken back, and the balance after this document as the edge knows it.
   */
  loyalty?: {
    memberName: string;
    phone: string;
    tierName: string | null;
    percent: string;
    earned: string;
    spent: string;
    givenBack: string;
    clawback: string;
    balance: string;
  } | null;
  /**
   * A sale with credit (ADR-0109): the customer it is charged to and how much; printed as a credit
   * slip in two copies, without VAT, QR or lottery. Absent or null otherwise.
   */
  credit?: {
    customerId: number;
    customerCode: string;
    customerName: string;
    amount: string;
  } | null;
  /** The till's heading and closing line (else the store's; ADR-0065, ADR-0289); absent on older receipts. */
  title?: string | null;
  footer?: string | null;
  /** TEST: the fake provider (ADR-0067), never a tax receipt; REAL: the store PosAPI (ADR-0065). */
  ebarimt: EdgeReceiptEbarimt;
}

/** The receipt's e-Barimt facts as kept on the edge: never the lottery or the QR (ADR-0065). */
export interface EdgeReceiptEbarimt {
  mode: 'TEST' | 'REAL';
  ddtd: string | null;
  status?: EbarimtStatus;
  /** PosAPI's `date` verbatim. */
  posapiDate?: string | null;
  receiptType?: ReceiptType;
  customerTin?: string | null;
  customerName?: string | null;
  merchantTin?: string | null;
  merchantName?: string | null;
  /** The ДДТД this receipt replaced (a partial return's new receipt). */
  inactiveId?: string | null;
  /** PosAPI's refusal, shown to the supervisor. */
  message?: string | null;
}

/**
 * What only a printer may see (ADR-0065, CLAUDE.md NEVER): the lottery and the QR data, held in
 * the edge's memory for the till's last receipt and for a late receipt until it is printed once.
 * Never stored, never logged.
 */
export interface EdgePrintSecrets {
  lottery: string | null;
  qrData: string | null;
}

/** A receipt to print: with the secrets while the edge still holds them, else a copy. */
export interface EdgePrintableReceipt {
  receipt: EdgeReceipt;
  print: EdgePrintSecrets | null;
  /** Printed before, or the secrets are gone: «ХУУЛБАР». */
  copy: boolean;
}

/** One payment type's money on a shift or a day (ADR-0111). */
export interface EdgePaymentTotal {
  paymentTypeId: number | null;
  name: string;
  kind: TenderKind;
  sales: string;
  refunds: string;
  net: string;
}

/** A sale or a return in the till's history (ADR-0111), newest first. */
export interface EdgeSaleListItem {
  clientId: string;
  kind: SaleKind;
  number: string;
  soldAt: string;
  total: string;
  /** The payment types' names (or the kinds' on older sales). */
  payments: string[];
  customerName: string | null;
  receiptType: ReceiptType | null;
  ebarimtStatus: EbarimtStatus | null;
}

/** The till's day (ADR-0111): its money by payment type and the banknotes counted last. */
export interface EdgeDaySummary {
  tillCode: string;
  tillName: string;
  day: string;
  /** When the day's first shift opened on this till; null without a shift. */
  startedAt: string | null;
  salesCount: number;
  returnsCount: number;
  payments: EdgePaymentTotal[];
  /** The float of the day's first shift plus cash sales less cash refunds. */
  expectedCash: string;
  counted: {
    clientId: string;
    counts: { note: number; count: number }[];
    total: string;
    cashierName: string;
    countedAt: string;
  } | null;
}

export interface EdgeDayCountRequest {
  /** A uuid drawn once per count: a repeated request keeps the same count. */
  clientId: string;
  day: string;
  counts: { note: number; count: number }[];
}

/** A company found by its registration number or TIN (`api.ebarimt.mn`, online only). */
export interface EdgeTaxpayer {
  tin: string;
  name: string;
  vatPayer: boolean;
}

export const EDGE_EBARIMT_GROUPS = ['READY', 'WAITING', 'CHECK', 'ERROR'] as const;
export type EdgeEbarimtGroup = (typeof EDGE_EBARIMT_GROUPS)[number];

/** One PosAPI operation of this edge as the supervisor's list shows it. */
export interface EdgeEbarimtItem {
  id: number;
  group: EdgeEbarimtGroup;
  op: 'ISSUE' | 'CANCEL';
  saleClientId: string;
  number: string;
  kind: SaleKind;
  tillCode: string;
  soldAt: string;
  total: string;
  receiptType: ReceiptType;
  status: string;
  ddtd: string | null;
  message: string | null;
  attempts: number;
  createdAt: string;
}

export interface EdgeEbarimtQueue {
  provider: 'fake' | 'posapi';
  posapi: PosapiInfoWire | null;
  items: EdgeEbarimtItem[];
}

/** A supervisor's decision on an unanswered receipt after looking it up on ebarimt.mn. */
export interface EdgeEbarimtResolveRequest {
  outcome: 'ISSUED' | 'NOT_ISSUED';
  /** NOT_ISSUED only, for a sale from the preceding business month. */
  reportMonth?: string;
  /** ISSUED: the ДДТД and PosAPI's date as ebarimt.mn shows them. */
  ddtd?: string | null;
  posapiDate?: string | null;
  approval: EdgeApproval | null;
}

export interface EdgeEbarimtSendDataRequest {
  approval: EdgeApproval | null;
}
