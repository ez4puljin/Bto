import { createHash, randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { TILL_WAREHOUSE_KINDS } from '@tugeel/shared/inventory';
import { CLASSIFICATION_CODE_PATTERN, DISTRICT_CODE_PATTERN } from '@tugeel/shared/mn';
import {
  isTillCode,
  normalizeTillCode,
  POS_LIMITS,
  type PosStatus,
  TILL_SETTING_KEYS,
  type TillSettingOverrides,
  type TillSettingValues,
} from '@tugeel/shared/pos';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { CategoriesService } from '../../catalog';
import { MoneyAccountsService } from '../../finance';
import { AuditService, type AuthContext, OrgService } from '../../identity';
import { SystemBinsService } from '../../inventory';
import {
  posCashiers,
  posPaymentTypes,
  posTillCategories,
  posTillPaymentTypes,
  posTills,
  posTillUsers,
} from '../schema';
import { PosEdgeNodesService } from './pos-edge-nodes.service';
import { PosPaymentTypesService } from './pos-payment-types.service';
import { PosReceiptTemplatesService } from './pos-receipt-templates.service';

export interface Till {
  id: number;
  edgeNodeId: number;
  /** The STORE warehouse it sells from (ADR-0123). */
  warehouseId: number;
  warehouseName: string | null;
  /** ADR-0124: the users who may sign in / approve at it (empty: everyone the store admits). */
  cashierUserIds: number[];
  supervisorUserIds: number[];
  /** ADR-0124: the categories it sells, with everything under them (empty: everything). */
  categoryIds: number[];
  code: string;
  name: string;
  printerHost: string | null;
  printerPort: number;
  /** ADR-0111: the till PC's printer as the admin noted it (information only). */
  printerName: string | null;
  drawerKick: boolean;
  /** ADR-0141: the receipt templates it prints with; null: the default of the kind. */
  saleTemplateId: number | null;
  returnTemplateId: number | null;
  /** ADR-0289: the till's own settings; null inherits the store's (`pos_settings`). */
  handoverMoneyAccountId: number | null;
  returnWindowDays: number | null;
  supervisorRequired: boolean | null;
  receiptTitle: string | null;
  receiptFooter: string | null;
  ebarimtDistrictCode: string | null;
  ebarimtClassificationCode: string | null;
  /**
   * ADR-0289: the payment types the till offers, as the admin chose them (in the store's order);
   * empty: every active type. A type made inactive since stays here and is not offered.
   */
  paymentTypeIds: number[];
  status: PosStatus;
  lastSaleAt: Date | null;
  pairingExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A till's own settings as the admin sends them (ADR-0289): absent keeps the value, null returns
 * to the store's.
 */
export type TillSettingsPatch = TillSettingOverrides;

export interface TillInput extends TillSettingsPatch {
  edgeNodeId: number;
  /** ADR-0137: a store's floor or a wholesale warehouse; its SALESFLOOR is what the till sells from. */
  warehouseId: number;
  code: string;
  name: string;
  printerHost: string | null;
  printerPort?: number;
  printerName?: string | null;
  drawerKick?: boolean;
}

export interface TillPatch extends TillSettingsPatch {
  name?: string;
  warehouseId?: number;
  printerHost?: string | null;
  printerPort?: number;
  printerName?: string | null;
  drawerKick?: boolean;
  saleTemplateId?: number | null;
  returnTemplateId?: number | null;
  status?: PosStatus;
}

type TillRow = typeof posTills.$inferSelect;

export interface TillAccessInput {
  cashierUserIds: readonly number[];
  supervisorUserIds: readonly number[];
  categoryIds: readonly number[];
}

/** What the accept path checks a document against (ADR-0124); null = no restriction. */
export interface TillAccess {
  cashiers: ReadonlySet<number> | null;
  supervisors: ReadonlySet<number> | null;
  /** Every category id the till sells, the subtrees expanded. */
  categories: ReadonlySet<number> | null;
}

/** The tills of the store (owner 2026-10-16: eight, each with its printer and drawer). */
@Injectable()
export class PosTillsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly nodes: PosEdgeNodesService,
    private readonly org: OrgService,
    private readonly categories: CategoriesService,
    private readonly systemBins: SystemBinsService,
    private readonly templates: PosReceiptTemplatesService,
    private readonly moneyAccounts: MoneyAccountsService,
    private readonly paymentTypes: PosPaymentTypesService,
  ) {}

  /** Trusted application context reader; no credentials or staff lists leave POS. */
  saleContexts(
    executor: Db | Tx = this.db,
  ): Promise<{ id: number; name: string; warehouseId: number }[]> {
    return executor
      .select({ id: posTills.id, name: posTills.name, warehouseId: posTills.warehouseId })
      .from(posTills)
      .where(eq(posTills.status, 'ACTIVE'))
      .orderBy(asc(posTills.id));
  }

  async list(filter: { edgeNodeId?: number } = {}): Promise<Till[]> {
    const rows = await this.db
      .select()
      .from(posTills)
      .where(filter.edgeNodeId ? eq(posTills.edgeNodeId, filter.edgeNodeId) : undefined)
      .orderBy(asc(posTills.edgeNodeId), asc(posTills.code));
    return this.views(rows);
  }

  async get(id: number, executor: Db | Tx = this.db): Promise<Till> {
    const [row] = await executor.select().from(posTills).where(eq(posTills.id, id));
    if (!row) throw notFound('pos_till', id);
    return this.viewOne(row, executor);
  }

  /** A node's till by the code its receipts carry; `POS_TILL_INACTIVE` unless it is active. */
  async activeByCode(edgeNodeId: number, code: string, executor: Db | Tx = this.db): Promise<Till> {
    const [row] = await executor
      .select()
      .from(posTills)
      .where(and(eq(posTills.edgeNodeId, edgeNodeId), eq(posTills.code, normalizeTillCode(code))));
    if (!row) {
      throw new AppError('POS_TILL_INACTIVE', `no till ${code} on edge ${edgeNodeId}`, { code });
    }
    if (row.status !== 'ACTIVE') {
      throw new AppError('POS_TILL_INACTIVE', `till ${code} is inactive`, { code });
    }
    return this.viewOne(row, executor);
  }

  async create(ctx: AuthContext, input: TillInput): Promise<Till> {
    const code = normalizeTillCode(input.code);
    if (!isTillCode(code)) throw invalid('code', 'pattern', 'capitals, digits and dashes, 1–8');
    const name = cleanName(input.name);
    const printerHost = cleanHost(input.printerHost);
    const overrides = cleanOverrides(input);
    const id = await inTransaction(this.db, async (tx) => {
      await this.nodes.get(input.edgeNodeId, tx);
      const warehouseId = input.warehouseId;
      await this.assertLocation(warehouseId, tx);
      await this.assertCashBox(overrides.handoverMoneyAccountId, tx);
      const [row] = await tx
        .insert(posTills)
        .values({
          edgeNodeId: input.edgeNodeId,
          warehouseId,
          code,
          name,
          printerHost,
          printerPort: input.printerPort ?? 9100,
          printerName: input.printerName?.trim() || null,
          drawerKick: input.drawerKick ?? true,
          ...overrides,
        })
        .onConflictDoNothing({ target: [posTills.edgeNodeId, posTills.code] })
        .returning({ id: posTills.id });
      if (!row) throw new AppError('DUPLICATE_VALUE', `till ${code} exists on this edge`, { code });
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'pos_tills',
        entityId: row.id,
        after: { edgeNodeId: input.edgeNodeId, warehouseId, code, name, printerHost, ...overrides },
      });
      return row.id;
    });
    return this.get(id);
  }

  async update(ctx: AuthContext, id: number, patch: TillPatch): Promise<Till> {
    const overrides = cleanOverrides(patch);
    await inTransaction(this.db, async (tx) => {
      const before = await this.get(id, tx);
      if (patch.warehouseId !== undefined && patch.warehouseId !== before.warehouseId) {
        await this.assertLocation(patch.warehouseId, tx);
      }
      await this.templates.assertKind(tx, patch.saleTemplateId, 'SALE', 'saleTemplateId');
      await this.templates.assertKind(tx, patch.returnTemplateId, 'RETURN', 'returnTemplateId');
      await this.assertCashBox(overrides.handoverMoneyAccountId, tx);
      const set = {
        ...(patch.name !== undefined ? { name: cleanName(patch.name) } : {}),
        ...(patch.warehouseId !== undefined ? { warehouseId: patch.warehouseId } : {}),
        ...(patch.printerHost !== undefined ? { printerHost: cleanHost(patch.printerHost) } : {}),
        ...(patch.printerPort !== undefined ? { printerPort: patch.printerPort } : {}),
        ...(patch.printerName !== undefined
          ? { printerName: patch.printerName?.trim() || null }
          : {}),
        ...(patch.drawerKick !== undefined ? { drawerKick: patch.drawerKick } : {}),
        ...(patch.saleTemplateId !== undefined ? { saleTemplateId: patch.saleTemplateId } : {}),
        ...(patch.returnTemplateId !== undefined
          ? { returnTemplateId: patch.returnTemplateId }
          : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...overrides,
      };
      await tx
        .update(posTills)
        .set({ ...set, updatedAt: sql`now()` })
        .where(eq(posTills.id, id));
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'pos_tills',
        entityId: id,
        before: {
          name: before.name,
          warehouseId: before.warehouseId,
          printerHost: before.printerHost,
          printerPort: before.printerPort,
          printerName: before.printerName,
          drawerKick: before.drawerKick,
          saleTemplateId: before.saleTemplateId,
          returnTemplateId: before.returnTemplateId,
          status: before.status,
          ...pickOverrides(before),
        },
        after: set,
      });
    });
    return this.get(id);
  }

  /** A six-digit code a manager types on a browser to make it this till (S2); shown once. */
  async issuePairingCode(ctx: AuthContext, id: number): Promise<{ code: string; expiresAt: Date }> {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = new Date(Date.now() + POS_LIMITS.pairingCodeMinutes * 60_000);
    await inTransaction(this.db, async (tx) => {
      await this.get(id, tx);
      await tx
        .update(posTills)
        .set({
          pairingCodeHash: createHash('sha256').update(`${id}:${code}`).digest('hex'),
          pairingExpiresAt: expiresAt,
          updatedAt: sql`now()`,
        })
        .where(eq(posTills.id, id));
      await this.audit.record(tx, ctx, {
        action: 'PAIRING_CODE',
        entity: 'pos_tills',
        entityId: id,
        after: { expiresAt },
      });
    });
    return { code, expiresAt };
  }

  private async views(rows: TillRow[], executor: Db | Tx = this.db): Promise<Till[]> {
    const names = await this.org.warehouseNames(
      [...new Set(rows.map((row) => row.warehouseId))],
      executor,
    );
    const ids = rows.map((row) => row.id);
    const users = ids.length
      ? await executor.select().from(posTillUsers).where(inArray(posTillUsers.tillId, ids))
      : [];
    const cats = ids.length
      ? await executor
          .select()
          .from(posTillCategories)
          .where(inArray(posTillCategories.tillId, ids))
      : [];
    const types = await this.paymentTypeRows(ids, executor);
    return rows.map((row) =>
      view(row, names.get(row.warehouseId) ?? null, {
        cashierUserIds: users
          .filter((u) => u.tillId === row.id && u.role === 'CASHIER')
          .map((u) => u.userId),
        supervisorUserIds: users
          .filter((u) => u.tillId === row.id && u.role === 'SUPERVISOR')
          .map((u) => u.userId),
        categoryIds: cats.filter((c) => c.tillId === row.id).map((c) => c.categoryId),
        paymentTypeIds: types.filter((t) => t.tillId === row.id).map((t) => t.paymentTypeId),
      }),
    );
  }

  /** The tills' chosen payment types (ADR-0289), in the types' order; one query for all. */
  async paymentTypeRows(
    tillIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<{ tillId: number; paymentTypeId: number; status: PosStatus }[]> {
    if (tillIds.length === 0) return [];
    return executor
      .select({
        tillId: posTillPaymentTypes.tillId,
        paymentTypeId: posTillPaymentTypes.paymentTypeId,
        status: posPaymentTypes.status,
      })
      .from(posTillPaymentTypes)
      .innerJoin(posPaymentTypes, eq(posPaymentTypes.id, posTillPaymentTypes.paymentTypeId))
      .where(inArray(posTillPaymentTypes.tillId, [...tillIds]))
      .orderBy(asc(posPaymentTypes.sort), asc(posPaymentTypes.id));
  }

  /**
   * The payment types the till offers (ADR-0289): the list replaces the old one; empty offers
   * every active type. Each must be an active type, and a list holds the active cash type
   * (returns pay back in cash).
   */
  async setPaymentTypes(
    ctx: AuthContext,
    id: number,
    paymentTypeIds: readonly number[],
  ): Promise<Till> {
    const wanted = [...new Set(paymentTypeIds)];
    if (wanted.length > POS_LIMITS.maxPaymentTypes) {
      throw invalid('paymentTypeIds', 'count', `at most ${POS_LIMITS.maxPaymentTypes}`);
    }
    await inTransaction(this.db, async (tx) => {
      const before = await this.get(id, tx);
      if (wanted.length > 0) {
        const known = await this.paymentTypes.byIds(wanted, tx);
        for (const typeId of wanted) {
          const type = known.get(typeId);
          if (!type) throw invalid('paymentTypeIds', 'exists', `no payment type ${typeId}`);
          if (type.status !== 'ACTIVE') {
            throw invalid('paymentTypeIds', 'active', `«${type.name}» is not offered`);
          }
        }
        if (![...known.values()].some((type) => type.kind === 'CASH')) {
          throw invalid('paymentTypeIds', 'cash', 'a till offers the cash type');
        }
      }
      await tx.delete(posTillPaymentTypes).where(eq(posTillPaymentTypes.tillId, id));
      if (wanted.length > 0) {
        await tx
          .insert(posTillPaymentTypes)
          .values(wanted.map((paymentTypeId) => ({ tillId: id, paymentTypeId })));
      }
      await tx
        .update(posTills)
        .set({ updatedAt: sql`now()` })
        .where(eq(posTills.id, id));
      await this.audit.record(tx, ctx, {
        action: 'PAYMENT_TYPES',
        entity: 'pos_tills',
        entityId: id,
        before: { paymentTypeIds: before.paymentTypeIds },
        after: { paymentTypeIds: wanted },
      });
    });
    return this.get(id);
  }

  /**
   * Sets who works the till and what it sells (ADR-0124): the lists replace the old ones; every
   * user must be a cashier of the store, every category must exist.
   */
  async setAccess(ctx: AuthContext, id: number, input: TillAccessInput): Promise<Till> {
    const cashierIds = [...new Set(input.cashierUserIds)];
    const supervisorIds = [...new Set(input.supervisorUserIds)];
    const categoryIds = [...new Set(input.categoryIds)];
    await inTransaction(this.db, async (tx) => {
      const before = await this.get(id, tx);
      const wanted = [...new Set([...cashierIds, ...supervisorIds])];
      if (wanted.length > 0) {
        const known = new Set(
          (
            await tx
              .select({ userId: posCashiers.userId })
              .from(posCashiers)
              .where(inArray(posCashiers.userId, wanted))
          ).map((row) => row.userId),
        );
        const missing = wanted.find((userId) => !known.has(userId));
        if (missing !== undefined) {
          throw invalid('cashierUserIds', 'cashier', `user ${missing} is not a cashier`);
        }
      }
      for (const categoryId of categoryIds) await this.categories.get(categoryId, tx);
      await tx.delete(posTillUsers).where(eq(posTillUsers.tillId, id));
      await tx.delete(posTillCategories).where(eq(posTillCategories.tillId, id));
      const userRows = [
        ...cashierIds.map((userId) => ({ tillId: id, userId, role: 'CASHIER' as const })),
        ...supervisorIds.map((userId) => ({ tillId: id, userId, role: 'SUPERVISOR' as const })),
      ];
      if (userRows.length) await tx.insert(posTillUsers).values(userRows);
      if (categoryIds.length) {
        await tx
          .insert(posTillCategories)
          .values(categoryIds.map((categoryId) => ({ tillId: id, categoryId })));
      }
      await this.audit.record(tx, ctx, {
        action: 'ACCESS',
        entity: 'pos_tills',
        entityId: id,
        before: {
          cashierUserIds: before.cashierUserIds,
          supervisorUserIds: before.supervisorUserIds,
          categoryIds: before.categoryIds,
        },
        after: { cashierUserIds: cashierIds, supervisorUserIds: supervisorIds, categoryIds },
      });
    });
    return this.get(id);
  }

  /** The till's restrictions with the category subtrees expanded (ADR-0124). */
  async accessOf(tillId: number, executor: Db | Tx = this.db): Promise<TillAccess> {
    const users = await executor.select().from(posTillUsers).where(eq(posTillUsers.tillId, tillId));
    const cats = await executor
      .select({ categoryId: posTillCategories.categoryId })
      .from(posTillCategories)
      .where(eq(posTillCategories.tillId, tillId));
    const cashiers = users.filter((u) => u.role === 'CASHIER').map((u) => u.userId);
    const supervisors = users.filter((u) => u.role === 'SUPERVISOR').map((u) => u.userId);
    const expanded = new Set<number>();
    for (const row of cats) {
      for (const id of await this.categories.subtreeIds(row.categoryId, executor)) expanded.add(id);
    }
    return {
      cashiers: cashiers.length ? new Set(cashiers) : null,
      supervisors: supervisors.length ? new Set(supervisors) : null,
      categories: cats.length ? expanded : null,
    };
  }

  private async viewOne(row: TillRow, executor: Db | Tx = this.db): Promise<Till> {
    const [till] = await this.views([row], executor);
    if (!till) throw new Error('till view returned nothing');
    return till;
  }

  /** ADR-0289: a till's own hand-over box is an active cash box, as the store's is. */
  private async assertCashBox(accountId: number | null | undefined, tx: Tx): Promise<void> {
    if (accountId === null || accountId === undefined) return;
    const account = await this.moneyAccounts.get(accountId, tx);
    if (account.kind !== 'CASH' || account.status !== 'ACTIVE') {
      throw invalid('handoverMoneyAccountId', 'cash', 'an active cash box');
    }
  }

  /**
   * ADR-0137: a till sells from a store's floor or a wholesale warehouse, anywhere in the company;
   * a wholesale warehouse gets its SALESFLOOR the first time a till is set to it.
   */
  private async assertLocation(warehouseId: number, tx: Tx): Promise<void> {
    const warehouse = await this.org.getWarehouse(warehouseId, tx);
    if (!TILL_WAREHOUSE_KINDS.includes(warehouse.kind)) {
      throw new AppError('WAREHOUSE_KIND_NOT_ALLOWED', 'a till sells from a store or a warehouse', {
        kind: warehouse.kind,
      });
    }
    await this.systemBins.ensureSalesfloor(tx, warehouseId);
  }

  async touchSale(tillId: number, soldAt: Date, tx: Tx): Promise<void> {
    await tx
      .update(posTills)
      .set({ lastSaleAt: sql`greatest(coalesce(${posTills.lastSaleAt}, ${soldAt}), ${soldAt})` })
      .where(eq(posTills.id, tillId));
  }
}

function cleanName(value: string): string {
  const name = value.trim();
  if (name.length === 0 || name.length > POS_LIMITS.maxName) {
    throw invalid('name', 'length', `1 to ${POS_LIMITS.maxName} characters`);
  }
  return name;
}

function cleanHost(value: string | null | undefined): string | null {
  const host = value?.trim() ?? '';
  if (host.length === 0) return null;
  if (host.length > 253 || /\s/.test(host)) throw invalid('printerHost', 'host', 'a host or IP');
  return host;
}

function view(
  row: TillRow,
  warehouseName: string | null = null,
  access: Pick<Till, 'cashierUserIds' | 'supervisorUserIds' | 'categoryIds' | 'paymentTypeIds'> = {
    cashierUserIds: [],
    supervisorUserIds: [],
    categoryIds: [],
    paymentTypeIds: [],
  },
): Till {
  return {
    id: row.id,
    edgeNodeId: row.edgeNodeId,
    warehouseId: row.warehouseId,
    warehouseName,
    ...access,
    code: row.code,
    name: row.name,
    printerHost: row.printerHost,
    printerPort: row.printerPort,
    printerName: row.printerName,
    drawerKick: row.drawerKick,
    saleTemplateId: row.saleTemplateId,
    returnTemplateId: row.returnTemplateId,
    ...pickOverrides(row),
    status: row.status,
    lastSaleAt: row.lastSaleAt,
    pairingExpiresAt: row.pairingExpiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The till's own settings of a row or a view (ADR-0289), every key present. */
function pickOverrides(source: { [K in keyof TillSettingValues]: TillSettingValues[K] | null }): {
  [K in keyof TillSettingValues]: TillSettingValues[K] | null;
} {
  return {
    handoverMoneyAccountId: source.handoverMoneyAccountId,
    returnWindowDays: source.returnWindowDays,
    supervisorRequired: source.supervisorRequired,
    receiptTitle: source.receiptTitle,
    receiptFooter: source.receiptFooter,
    ebarimtDistrictCode: source.ebarimtDistrictCode,
    ebarimtClassificationCode: source.ebarimtClassificationCode,
  };
}

/**
 * The till's own settings of a patch, checked (ADR-0289): only the keys present; null returns to
 * the store's value, a blank text too. The cash box is checked against finance in the transaction.
 */
function cleanOverrides(patch: TillSettingsPatch): TillSettingOverrides {
  const out: Record<string, unknown> = {};
  for (const key of TILL_SETTING_KEYS) {
    const value = patch[key];
    if (value === undefined) continue;
    out[key] = value === null ? null : cleanOverride(key, value);
  }
  return out;
}

function cleanOverride(key: (typeof TILL_SETTING_KEYS)[number], value: unknown): unknown {
  switch (key) {
    case 'handoverMoneyAccountId':
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
        throw invalid(key, 'id', 'a money account id');
      }
      return value;
    case 'returnWindowDays':
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > POS_LIMITS.maxReturnWindowDays
      ) {
        throw invalid(key, 'range', `0 to ${POS_LIMITS.maxReturnWindowDays} days`);
      }
      return value;
    case 'supervisorRequired':
      if (typeof value !== 'boolean') throw invalid(key, 'boolean', 'true or false');
      return value;
    case 'receiptTitle':
    case 'receiptFooter': {
      const text = String(value).trim();
      if (text.length === 0) return null;
      if (text.length > POS_LIMITS.maxReceiptText) {
        throw invalid(key, 'length', `at most ${POS_LIMITS.maxReceiptText} characters`);
      }
      return text;
    }
    case 'ebarimtDistrictCode':
    case 'ebarimtClassificationCode': {
      const code = String(value).trim();
      if (code.length === 0) return null;
      const pattern =
        key === 'ebarimtDistrictCode' ? DISTRICT_CODE_PATTERN : CLASSIFICATION_CODE_PATTERN;
      if (!pattern.test(code)) throw invalid(key, 'pattern', pattern.source);
      return code;
    }
  }
}
