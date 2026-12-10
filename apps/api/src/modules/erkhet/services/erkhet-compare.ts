import {
  ERKHET_PRICE_TOLERANCE,
  type ErkhetSyncIssue,
  type ErkhetSyncKind,
} from '@tugeel/shared/erkhet';
import type { SettlementGroup } from '@tugeel/shared/finance';
import { lookupCandidates } from '@tugeel/shared/gtin';
import type { Decimal } from '@tugeel/shared/money';
import { normalizeMnPhone } from '@tugeel/shared/phone';
import type { CustomerKind } from '@tugeel/shared/taxpayer';
import { nameKey, normalizeName } from '@tugeel/shared/text';
import type { ErkhetItemPlan, ErkhetListSummary } from '../schema';
import type { ErkhetCustomerRow, ErkhetItemRow } from './erkhet-sheets';

/** A row a check found to differ, before it is stored. */
export interface FoundItem {
  kind: ErkhetSyncKind;
  issue: ErkhetSyncIssue;
  erkhetCode: string | null;
  erkhetName: string | null;
  erkhetGroup: string | null;
  erkhetBarcodes: string | null;
  erkhetPrice: Decimal | null;
  btoId: number | null;
  btoCode: string | null;
  btoName: string | null;
  btoPrice: Decimal | null;
  plan: ErkhetItemPlan | null;
}

export interface Compared {
  items: FoundItem[];
  summary: ErkhetListSummary;
}

/** An Erkhet item and the one active Bto product it was found to be (ADR-0291). */
export interface ErkhetPair {
  row: ErkhetItemRow;
  productId: number;
}

export interface ComparedProducts extends Compared {
  /** Every item paired with one active Bto product, whatever its issue: the details' fill. */
  pairs: ErkhetPair[];
}

export interface BtoCustomer {
  id: number;
  code: string;
  name: string;
  status: 'ACTIVE' | 'INACTIVE';
  kind: CustomerKind;
  categoryId: number | null;
  settlementGroup: SettlementGroup;
  /** The buying side of a supplier (ADR-0306): Erkhet's partner is the supplier in Bto. */
  supplierId?: number | null;
}

export interface BtoProduct {
  id: number;
  sku: string;
  name: string;
  status: 'ACTIVE' | 'INACTIVE';
  /** Barcodes on its units. */
  barcodes: number;
}

const blank = {
  erkhetCode: null,
  erkhetName: null,
  erkhetGroup: null,
  erkhetBarcodes: null,
  erkhetPrice: null,
  btoId: null,
  btoCode: null,
  btoName: null,
  btoPrice: null,
  plan: null,
} satisfies Omit<FoundItem, 'kind' | 'issue'>;

function summaryOf(erkhet: number, bto: number, agreed: number, items: FoundItem[]) {
  const issues: Partial<Record<ErkhetSyncIssue, number>> = {};
  for (const item of items) issues[item.issue] = (issues[item.issue] ?? 0) + 1;
  return { erkhet, bto, agreed, issues } satisfies ErkhetListSummary;
}

/** A customer code as Bto takes it (`customers_code_format`). */
const BTO_CUSTOMER_CODE = /^[0-9]{1,20}$/;

/** The value most rows hold; the first seen wins a tie. */
function mostCommon<T>(values: readonly T[]): T | undefined {
  const counts = new Map<T, number>();
  let best: T | undefined;
  let bestCount = 0;
  for (const value of values) {
    const count = (counts.get(value) ?? 0) + 1;
    counts.set(value, count);
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

/** The first mobile number in Erkhet's «Утас» cell, as Bto stores phones; null when none reads. */
export function firstPhone(cell: string): string | null {
  for (const part of cell.split(/[^0-9+]+/)) {
    if (part.length < 8) continue;
    const phone = normalizeMnPhone(part);
    if (phone) return phone;
  }
  return null;
}

/**
 * Erkhet's customers against Bto's, by code (ADR-0203 #3). A customer Erkhet has and Bto lacks can
 * be added only when its Erkhet group is a category in Bto: the groups left out at the migration
 * (Kharkhorin, the suppliers; ADR-0107) have none and stay out. A new customer takes the
 * settlement group and the kind most customers of its category have.
 */
export function compareCustomers(
  erkhet: readonly ErkhetCustomerRow[],
  bto: readonly BtoCustomer[],
  categoryOf: (groupName: string) => { id: number; active: boolean } | null,
  /** The category of ADR-0296 for a group Bto has no category of; null: such customers stay out. */
  heldBack: { id: number; active: boolean } | null = null,
  /**
   * Bto's supplier codes (ADR-0306): Erkhet keeps one list of partners, Bto a customer or a
   * supplier for each; a partner Bto has as a supplier is there, never added as a customer too.
   */
  supplierCodes: ReadonlySet<string> = new Set(),
): Compared {
  const items: FoundItem[] = [];
  const byCode = new Map(bto.map((customer) => [customer.code, customer]));
  const membersOf = new Map<number, BtoCustomer[]>();
  for (const customer of bto) {
    if (customer.categoryId === null) continue;
    const members = membersOf.get(customer.categoryId) ?? [];
    members.push(customer);
    membersOf.set(customer.categoryId, members);
  }
  const everyGroup = mostCommon(bto.map((customer) => customer.settlementGroup)) ?? 'DAY_20';
  const seen = new Set<string>();
  let agreed = 0;
  for (const row of erkhet) {
    if (seen.has(row.code)) continue;
    seen.add(row.code);
    const side = {
      ...blank,
      erkhetCode: row.code,
      erkhetName: row.name,
      erkhetGroup: [row.groupCode, row.groupName].filter(Boolean).join(' ') || null,
    };
    const customer = byCode.get(row.code);
    // A supplier's partner (its buying side or no customer card at all) is the supplier's to keep.
    if (customer?.supplierId || (!customer && supplierCodes.has(row.code))) {
      agreed += 1;
      continue;
    }
    if (customer) {
      const ours = { btoId: customer.id, btoCode: customer.code, btoName: customer.name };
      if (customer.status !== 'ACTIVE') {
        items.push({ kind: 'CUSTOMER', issue: 'INACTIVE_IN_BTO', ...side, ...ours });
      } else if (normalizeName(customer.name) !== row.name) {
        items.push({ kind: 'CUSTOMER', issue: 'NAME_DIFFERS', ...side, ...ours });
      } else {
        agreed += 1;
      }
      continue;
    }
    const own = row.groupName ? categoryOf(row.groupName) : null;
    const category = own?.active ? own : heldBack?.active ? heldBack : null;
    if (!category || !row.name) {
      items.push({ kind: 'CUSTOMER', issue: 'GROUP_NOT_TAKEN', ...side });
      continue;
    }
    // A code with a letter cannot be a code in Bto: at the migration such a customer took another
    // code (ADR-0107), so it is shown without a plan and never added a second time from here.
    if (!BTO_CUSTOMER_CODE.test(row.code)) {
      items.push({ kind: 'CUSTOMER', issue: 'MISSING_IN_BTO', ...side });
      continue;
    }
    const members = membersOf.get(category.id) ?? [];
    items.push({
      kind: 'CUSTOMER',
      issue: 'MISSING_IN_BTO',
      ...side,
      plan: {
        categoryId: category.id,
        settlementGroup: mostCommon(members.map((member) => member.settlementGroup)) ?? everyGroup,
        kind: mostCommon(members.map((member) => member.kind)) ?? 'COMPANY',
        phone: firstPhone(row.phone),
      },
    });
  }
  let active = 0;
  for (const customer of bto) {
    if (customer.status !== 'ACTIVE') continue;
    active += 1;
    if (seen.has(customer.code)) continue;
    items.push({
      kind: 'CUSTOMER',
      issue: 'MISSING_IN_ERKHET',
      ...blank,
      btoId: customer.id,
      btoCode: customer.code,
      btoName: customer.name,
    });
  }
  return { items, summary: summaryOf(seen.size, active, agreed, items) };
}

/**
 * Every lookup key the barcodes of Erkhet's items may be stored under in Bto, and their codes too:
 * an old Erkhet code («26Q3285») sits on the Bto product as a barcode (ADR-0296).
 */
export function itemLookupKeys(erkhet: readonly ErkhetItemRow[]): string[] {
  const keys = new Set<string>();
  for (const row of erkhet) {
    const codes = erkhetCodeAsBarcode(row.code) ? [...row.barcodes, row.code] : row.barcodes;
    for (const code of codes) {
      for (const key of lookupCandidates(code)) keys.add(key);
    }
  }
  return [...keys];
}

/** Erkhet's code is not all digits (`26Q3285`, `25Q4002`): a code Bto keeps as a barcode. */
export function erkhetCodeAsBarcode(code: string): boolean {
  return code !== '' && !/^[0-9]+$/.test(code);
}

/**
 * The Bto product that carries the item's own code as a barcode (ADR-0296): when Bto gave an Erkhet
 * item a new code (ADR-0098), the old one, letters and all, was kept as its barcode.
 */
function byCodeBarcode(
  row: ErkhetItemRow,
  ownerOf: ReadonlyMap<string, number>,
  byId: ReadonlyMap<number, BtoProduct>,
): BtoProduct | undefined {
  if (!erkhetCodeAsBarcode(row.code)) return undefined;
  const owners = new Set<number>();
  for (const key of lookupCandidates(row.code)) {
    const owner = ownerOf.get(key);
    if (owner !== undefined && byId.has(owner)) owners.add(owner);
  }
  return owners.size === 1 ? byId.get([...owners][0] ?? 0) : undefined;
}

/** The lookup keys of the barcodes more than one Erkhet item bears: they tell no item apart. */
function repeatedBarcodes(erkhet: readonly ErkhetItemRow[]): ReadonlySet<string> {
  const holders = new Map<string, string>();
  const repeated = new Set<string>();
  for (const row of erkhet) {
    for (const code of row.barcodes) {
      for (const key of lookupCandidates(code)) {
        const holder = holders.get(key);
        if (holder === undefined) holders.set(key, row.code);
        else if (holder !== row.code) repeated.add(key);
      }
    }
  }
  return repeated;
}

/**
 * What «Bto-д нэмэх» needs of Erkhet's list beyond the row's columns (ADR-0222); `barcodes`, when
 * given, are the ones the new product takes in place of the row's own (ADR-0318).
 */
function planOf(row: ErkhetItemRow, barcodes: string[] | null) {
  return {
    unitCode: row.unitCode || null,
    unitName: row.unitName || null,
    packRatio: row.packRatio,
    weight: row.weight,
    ...(barcodes ? { barcodes } : {}),
  };
}

/** Erkhet's side of a product row. */
function sideOf(row: ErkhetItemRow) {
  return {
    ...blank,
    erkhetCode: row.code,
    erkhetName: row.name,
    erkhetGroup: row.category || null,
    erkhetBarcodes: row.barcodes.join(', ') || null,
    erkhetPrice: row.price,
  };
}

/**
 * The Bto product an item's code settles when its barcodes do not (ADR-0277): the product with
 * that code, when it has no barcode (the code is all there is to go by) or bears the same name.
 * Codes differ between the systems (ADR-0098), so a code alone never pairs two products that both
 * have barcodes and different names.
 */
function byCode(
  row: ErkhetItemRow,
  bySku: ReadonlyMap<string, BtoProduct>,
): BtoProduct | undefined {
  const same = bySku.get(row.code);
  if (!same) return undefined;
  if (same.barcodes === 0 || nameKey(same.name) === nameKey(row.name)) return same;
  return undefined;
}

/**
 * Erkhet's items against Bto's products (ADR-0203 #4). The codes differ between the systems
 * (ADR-0098), so an item is found by its barcodes. One whose barcodes no Bto product carries, or
 * that has none, is found by its code (ADR-0277): in a Bto product without a barcode, or in one of
 * the same name.
 * The price compared is Erkhet's «Нэгж үнэ» against Bto's warehouse price in force today, both per
 * base unit.
 */
export function compareProducts(
  erkhet: readonly ErkhetItemRow[],
  bto: readonly BtoProduct[],
  ownerOf: ReadonlyMap<string, number>,
  priceOf: ReadonlyMap<number, Decimal>,
): ComparedProducts {
  const items: FoundItem[] = [];
  const pairs: ErkhetPair[] = [];
  const byId = new Map(bto.map((product) => [product.id, product]));
  const bySku = new Map(bto.map((product) => [product.sku, product]));
  const matched = new Set<number>();
  const seen = new Set<string>();
  const repeated = repeatedBarcodes(erkhet);
  /** Items without a barcode that their code does not settle: tried by name once all else paired. */
  const unsettled: { row: ErkhetItemRow; side: ReturnType<typeof sideOf> }[] = [];
  let agreed = 0;
  const settle = (row: ErkhetItemRow, side: ReturnType<typeof sideOf>, product: BtoProduct) => {
    matched.add(product.id);
    const price = priceOf.get(product.id);
    const ours = {
      btoId: product.id,
      btoCode: product.sku,
      btoName: product.name,
      btoPrice: price ?? null,
    };
    if (product.status !== 'ACTIVE') {
      items.push({ kind: 'PRODUCT', issue: 'INACTIVE_IN_BTO', ...side, ...ours });
      return;
    }
    pairs.push({ row, productId: product.id });
    if (price === undefined) {
      items.push({ kind: 'PRODUCT', issue: 'NO_BTO_PRICE', ...side, ...ours });
    } else if (
      row.price !== null &&
      row.price.gt(0) &&
      row.price.minus(price).abs().gt(ERKHET_PRICE_TOLERANCE)
    ) {
      items.push({ kind: 'PRODUCT', issue: 'PRICE_DIFFERS', ...side, ...ours });
    } else {
      agreed += 1;
    }
  };
  for (const row of erkhet) {
    if (seen.has(row.code)) continue;
    seen.add(row.code);
    const side = sideOf(row);
    let product: BtoProduct | undefined;
    // ADR-0318: an old code kept as a Bto barcode is the item's pair before any barcode, and an item
    // with such a code is never found by a barcode another Erkhet item repeats.
    const coded = byCodeBarcode(row, ownerOf, byId);
    if (coded) {
      settle(row, side, coded);
      continue;
    }
    const lettered = erkhetCodeAsBarcode(row.code);
    const barcodes = lettered
      ? row.barcodes.filter((code) => !lookupCandidates(code).some((key) => repeated.has(key)))
      : row.barcodes;
    if (barcodes.length > 0) {
      const owners = new Set<number>();
      for (const code of barcodes) {
        for (const key of lookupCandidates(code)) {
          const owner = ownerOf.get(key);
          if (owner !== undefined && byId.has(owner)) owners.add(owner);
        }
      }
      // Barcodes that no Bto product carries: the item's code settles it when it can (ADR-0277),
      // else the item is missing in Bto.
      if (owners.size === 0) product = byCode(row, bySku);
      if (owners.size === 0 && !product) {
        items.push({
          kind: 'PRODUCT',
          issue: 'MISSING_IN_BTO',
          ...side,
          plan: planOf(row, lettered ? [...barcodes, row.code] : null),
        });
        continue;
      }
      if (owners.size > 1) {
        const found = [...owners].sort((a, b) => a - b).map((id) => byId.get(id));
        for (const id of owners) matched.add(id);
        items.push({
          kind: 'PRODUCT',
          issue: 'AMBIGUOUS',
          ...side,
          btoCode: found.map((one) => one?.sku).join(', '),
          btoName: found.map((one) => one?.name).join(' · '),
        });
        continue;
      }
      if (owners.size === 1) product = byId.get([...owners][0] ?? 0);
    } else {
      product = byCode(row, bySku);
      if (!product) {
        unsettled.push({ row, side });
        continue;
      }
    }
    if (product) settle(row, side, product);
  }
  // ADR-0291: an item without a barcode whose code Bto does not hold (Erkhet's «26Q…» codes became
  // Bto's «905…», ADR-0098) is the Bto product of the same name, when exactly one product not paired
  // yet bears it and no other such item does.
  const nameCount = new Map<string, number>();
  for (const { row } of unsettled) {
    nameCount.set(nameKey(row.name), (nameCount.get(nameKey(row.name)) ?? 0) + 1);
  }
  const byName = new Map<string, BtoProduct | null>();
  for (const product of bto) {
    if (matched.has(product.id)) continue;
    const key = nameKey(product.name);
    byName.set(key, byName.has(key) ? null : product);
  }
  for (const { row, side } of unsettled) {
    const key = nameKey(row.name);
    const named = nameCount.get(key) === 1 ? byName.get(key) : null;
    if (row.name && named && !matched.has(named.id)) {
      settle(row, side, named);
      continue;
    }
    const sameCode = bySku.get(row.code);
    // ADR-0318: an item with an old code that nothing pairs comes in with the code as its barcode,
    // unless Bto products not paired yet bear its name: those stay for a person, never doubled.
    if (erkhetCodeAsBarcode(row.code) && !sameCode && !byName.has(key)) {
      items.push({
        kind: 'PRODUCT',
        issue: 'MISSING_IN_BTO',
        ...side,
        plan: planOf(row, [row.code]),
      });
      continue;
    }
    items.push({
      kind: 'PRODUCT',
      issue: 'NO_BARCODE',
      ...side,
      ...(sameCode ? { btoId: sameCode.id, btoCode: sameCode.sku, btoName: sameCode.name } : {}),
    });
    if (sameCode) matched.add(sameCode.id);
  }
  let active = 0;
  for (const product of bto) {
    if (product.status !== 'ACTIVE') continue;
    active += 1;
    if (matched.has(product.id)) continue;
    items.push({
      kind: 'PRODUCT',
      issue: 'MISSING_IN_ERKHET',
      ...blank,
      btoId: product.id,
      btoCode: product.sku,
      btoName: product.name,
      btoPrice: priceOf.get(product.id) ?? null,
    });
  }
  return { items, pairs, summary: summaryOf(seen.size, active, agreed, items) };
}
