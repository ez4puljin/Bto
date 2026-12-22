import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Decimal } from '@tugeel/shared/money';
import {
  defaultWholeUomId,
  type LocationPriceSettings,
  markedUpPrice,
  markedUpRatioPrice,
  PRICE_ROUNDINGS,
} from '@tugeel/shared/pricing';
import { businessDate } from '@tugeel/shared/time';
import { and, asc, desc, eq, gt, isNotNull, lte, or, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { CatalogService, UnitConversionService } from '../../catalog';
import {
  type Actor,
  actorUserId,
  type AuthContext,
  AuditService,
  OrgService,
  ScopeService,
} from '../../identity';
import {
  ReceiptPriceQueryService,
  type SupplierReceiptPricingFacts,
  type SupplierReceiptPrices,
} from '../../inventory';
import { SuppliersService } from '../../partners';
import {
  type BasePriceEventDto,
  type BasePriceViewDto,
  type LocationPriceRuleDto,
  type LocationPriceRuleInputDto,
  type ManualBasePriceInputDto,
  type SupplierPriceRuleDto,
  type SupplierPriceRuleInputDto,
} from '../dto/supplier-pricing.dto';
import {
  basePriceEvents,
  basePriceStates,
  locationPriceRules,
  locationPriceRuleVersions,
  productPrices,
  supplierMarkupRules,
  supplierPriceRules,
  priceReviews,
} from '../schema';
import {
  type BasePriceObserver,
  PRICE_CHANGE_NOTIFIER,
  SUPPLIER_MARKUP_RULES,
  type PriceChangeNotifier,
  type ReceiptPriceChanges,
} from './base-price-ports';
import { RULE_CHANGE_REASON } from './price-changes.service';
import { PriceProfilesService } from './price-profiles.service';
import { ProductPricesService } from './product-prices.service';
import { SaleReadinessService } from './sale-readiness.service';
import type {
  ResolvedMarkupRule,
  SupplierMarkupRulesService,
} from './supplier-markup-rules.service';
import { inForceSql } from './support';

type RuleInput = SupplierPriceRuleInputDto;
type EventRow = typeof basePriceEvents.$inferSelect;
type SkipReason =
  | 'RULE_NOT_CONFIGURED'
  | 'PRINTED_PRICE_MISSING'
  | 'PRINTED_PRICE_CONFLICT'
  | 'PRICE_OUT_OF_RANGE'
  | 'PRICE_DECREASE'
  | 'RECEIPT_REPRICED'
  | typeof LATER_RECEIPT_REASON
  | typeof RECEIPT_LINE_REMOVED_REASON;
const MAX_PRICE = new Decimal('999999999999');
const PRICING_GATE = 72_030_003;
/** The reason on the event of a product an edit took off its posted receipt (ADR-0363). */
export const RECEIPT_LINE_REMOVED_REASON = 'RECEIPT_LINE_REMOVED';
/** The reason on a changed price of a receipt a later receipt has replaced for the product (ADR-0368). */
export const LATER_RECEIPT_REASON = 'LATER_RECEIPT';
/** The reason on a price a person put in force from the price review (ADR-0307). */
export const PRICE_REVIEW_REASON = 'PRICE_REVIEW';

/** Canonical base selling prices, derived from printed receipt facts, independent of stock cost. */
@Injectable()
export class SupplierPricingService
  implements SupplierReceiptPrices, BasePriceObserver, OnModuleInit
{
  private notifier: PriceChangeNotifier | null = null;
  /** Resolved at start: the rules service takes this one for the gate (a constructor cycle). */
  private markupRules!: SupplierMarkupRulesService;
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly units: UnitConversionService,
    private readonly suppliers: SuppliersService,
    private readonly org: OrgService,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly prices: ProductPricesService,
    private readonly profiles: PriceProfilesService,
    private readonly readiness: SaleReadinessService,
    private readonly receiptPrices: ReceiptPriceQueryService,
    private readonly moduleRef: ModuleRef,
  ) {}

  onModuleInit(): void {
    this.markupRules = this.moduleRef.get<SupplierMarkupRulesService>(SUPPLIER_MARKUP_RULES, {
      strict: false,
    });
    try {
      this.notifier = this.moduleRef.get<PriceChangeNotifier>(PRICE_CHANGE_NOTIFIER, {
        strict: false,
      });
    } catch {
      this.notifier = null;
    }
  }

  async lockInTx(tx: Tx): Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${PRICING_GATE})`);
  }

  async isEnabledInTx(tx: Tx, supplierId: number): Promise<boolean> {
    const [rule] = await tx
      .select()
      .from(supplierPriceRules)
      .where(eq(supplierPriceRules.supplierId, supplierId));
    return rule?.enabled === true;
  }

  async pricedInTx(tx: Tx, receiptId: number): Promise<boolean> {
    const [event] = await tx
      .select({ id: basePriceEvents.id })
      .from(basePriceEvents)
      .where(eq(basePriceEvents.receiptId, receiptId))
      .limit(1);
    return event !== undefined;
  }

  async supplierRules(): Promise<SupplierPriceRuleDto[]> {
    const rows = await this.db
      .select()
      .from(supplierPriceRules)
      .orderBy(asc(supplierPriceRules.supplierId));
    const names = new Map(
      (await this.suppliers.getMany(rows.map((r) => r.supplierId))).map((s) => [s.id, s.name]),
    );
    return rows.map((r) => ({
      ...r,
      supplierName: names.get(r.supplierId) ?? '',
      markupPct: r.markupPct.toFixed(),
      markupAmount: r.markupAmount.toFixed(0),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async setSupplierRule(
    ctx: AuthContext,
    supplierId: number,
    input: RuleInput,
  ): Promise<SupplierPriceRuleDto> {
    checkRule(input);
    await inTransaction(this.db, async (tx) => {
      await this.lockInTx(tx);
      await this.suppliers.get(supplierId, tx);
      const [current] = await tx
        .select()
        .from(supplierPriceRules)
        .where(eq(supplierPriceRules.supplierId, supplierId));
      if ((current?.version ?? 0) !== input.expectedVersion) throw stale();
      const values = {
        enabled: input.enabled,
        markupPct: new Decimal(input.markupPct),
        markupAmount: new Decimal(input.markupAmount),
        rounding: input.rounding,
        version: (current?.version ?? 0) + 1,
        updatedBy: ctx.userId,
        updatedAt: sql`clock_timestamp()`,
      };
      if (current)
        await tx
          .update(supplierPriceRules)
          .set(values)
          .where(eq(supplierPriceRules.supplierId, supplierId));
      else await tx.insert(supplierPriceRules).values({ supplierId, ...values });
      // ADR-0286: receipts price from the supplier's lines; this markup is its «бүх бараа» line.
      const line = {
        markupPct: values.markupPct,
        markupAmount: values.markupAmount,
        rounding: values.rounding,
        updatedBy: ctx.userId,
        updatedAt: sql`clock_timestamp()`,
      };
      const allLine = and(
        eq(supplierMarkupRules.supplierId, supplierId),
        eq(supplierMarkupRules.scope, 'ALL'),
      );
      const [existing] = await tx
        .select({ id: supplierMarkupRules.id })
        .from(supplierMarkupRules)
        .where(allLine);
      if (existing) await tx.update(supplierMarkupRules).set(line).where(allLine);
      else await tx.insert(supplierMarkupRules).values({ supplierId, scope: 'ALL', ...line });
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'supplier_price_rules',
        entityId: supplierId,
        after: { enabled: input.enabled, version: values.version },
      });
    });
    const result = (await this.supplierRules()).find((r) => r.supplierId === supplierId);
    if (!result) throw new Error('supplier rule missing after save');
    return result;
  }

  async locationRules(): Promise<LocationPriceRuleDto[]> {
    const rows = await this.db
      .select()
      .from(locationPriceRules)
      .orderBy(asc(locationPriceRules.warehouseId));
    const names = await this.org.warehouseNames(rows.map((r) => r.warehouseId));
    return rows.map((r) => ({
      ...r,
      warehouseName: names.get(r.warehouseId) ?? '',
      markupPct: r.markupPct.toFixed(),
      markupAmount: r.markupAmount.toFixed(0),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async setLocationRule(
    ctx: AuthContext,
    warehouseId: number,
    input: LocationPriceRuleInputDto,
  ): Promise<LocationPriceRuleDto> {
    this.scope.assertCanWriteWarehouse(ctx, warehouseId);
    checkRule(input);
    if (
      input.priceType === 'BASE' &&
      (!new Decimal(input.markupPct).isZero() || !new Decimal(input.markupAmount).isZero())
    )
      throw invalid('priceType', 'base', 'base prices do not carry a location uplift');
    await inTransaction(this.db, async (tx) => {
      await this.lockInTx(tx);
      const warehouse = await this.org.getWarehouse(warehouseId, tx);
      if (warehouse.kind === 'TRANSIT')
        throw invalid('warehouseId', 'sellingLocation', 'transit is not a selling location');
      const [current] = await tx
        .select()
        .from(locationPriceRules)
        .where(eq(locationPriceRules.warehouseId, warehouseId));
      if ((current?.version ?? 0) !== input.expectedVersion) throw stale();
      const values = {
        enabled: input.enabled,
        priceType: input.priceType,
        markupPct: new Decimal(input.markupPct),
        markupAmount: new Decimal(input.markupAmount),
        rounding: input.rounding,
        version: (current?.version ?? 0) + 1,
        updatedBy: ctx.userId,
        updatedAt: sql`clock_timestamp()`,
      };
      if (current)
        await tx
          .update(locationPriceRules)
          .set(values)
          .where(eq(locationPriceRules.warehouseId, warehouseId));
      else await tx.insert(locationPriceRules).values({ warehouseId, ...values });
      await tx.insert(locationPriceRuleVersions).values({
        warehouseId,
        enabled: values.enabled,
        priceType: values.priceType,
        markupPct: values.markupPct,
        markupAmount: values.markupAmount,
        rounding: values.rounding,
        version: values.version,
        validFrom: businessDate(),
        createdBy: ctx.userId,
      });
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'location_price_rules',
        entityId: warehouseId,
        after: { enabled: input.enabled, priceType: input.priceType, version: values.version },
      });
    });
    const result = (await this.locationRules()).find((r) => r.warehouseId === warehouseId);
    if (!result) throw new Error('location rule missing after save');
    return result;
  }

  async locationSettings(
    warehouseId: number,
    executor: Db | Tx = this.db,
    date = businessDate(),
  ): Promise<LocationPriceSettings | null> {
    const [row] = await executor
      .select()
      .from(locationPriceRuleVersions)
      .where(
        and(
          eq(locationPriceRuleVersions.warehouseId, warehouseId),
          lte(locationPriceRuleVersions.validFrom, date),
        ),
      )
      .orderBy(desc(locationPriceRuleVersions.validFrom), desc(locationPriceRuleVersions.id))
      .limit(1);
    return !row?.enabled
      ? null
      : {
          warehouseId,
          priceType: row.priceType,
          markupPct: row.markupPct.toFixed(),
          markupAmount: row.markupAmount.toFixed(0),
          rounding: row.rounding,
        };
  }

  async baseView(ctx: AuthContext, productId: number): Promise<BasePriceViewDto> {
    const [product] = await this.catalog.getMany([productId]);
    if (!product) throw notFound('product', productId);
    const current =
      (await this.prices.inForce([productId], businessDate())).get(productId)?.warehousePrice ??
      null;
    const [state] = await this.db
      .select()
      .from(basePriceStates)
      .where(eq(basePriceStates.productId, productId));
    const rows = await this.db
      .select()
      .from(basePriceEvents)
      .where(eq(basePriceEvents.productId, productId))
      .orderBy(desc(basePriceEvents.id))
      .limit(100);
    const latest = rows[0];
    const [applied] = await this.db
      .select()
      .from(basePriceEvents)
      .where(
        and(
          eq(basePriceEvents.productId, productId),
          sql`${basePriceEvents.kind} <> 'SKIPPED'`,
          lte(basePriceEvents.validFrom, businessDate()),
        ),
      )
      .orderBy(desc(basePriceEvents.id))
      .limit(1);
    const source =
      current === null
        ? null
        : applied?.newBasePrice && !current.eq(applied.newBasePrice)
          ? 'MANUAL'
          : applied
            ? applied.kind === 'MANUAL'
              ? 'MANUAL'
              : 'RECEIPT'
            : (state?.source ?? 'LEGACY');
    const base = (await this.units.currentUnits([productId])).get(productId)?.find((u) => u.isBase);
    return {
      productId,
      sku: product.sku,
      name: product.name,
      baseUomName: base?.uomName ?? '',
      basePrice: current?.toFixed(0) ?? null,
      source,
      lastEventId: state?.lastEventId ?? latest?.id ?? null,
      receiptId: applied?.receiptId ?? null,
      receiptNumber: applied?.receiptNumber ?? null,
      history: rows.map((row) => eventDto(row, product.sku, product.name, ctx)),
    };
  }

  async receiptChanges(ctx: AuthContext, receiptId: number): Promise<BasePriceEventDto[]> {
    const rows = await this.db
      .select()
      .from(basePriceEvents)
      .where(eq(basePriceEvents.receiptId, receiptId))
      .orderBy(asc(basePriceEvents.id));
    const products = new Map(
      (await this.catalog.getMany([...new Set(rows.map((r) => r.productId))])).map((p) => [
        p.id,
        p,
      ]),
    );
    return rows.map((row) =>
      eventDto(
        row,
        products.get(row.productId)?.sku ?? '',
        products.get(row.productId)?.name ?? '',
        ctx,
      ),
    );
  }

  async setManual(
    ctx: AuthContext,
    productId: number,
    input: ManualBasePriceInputDto,
  ): Promise<BasePriceViewDto> {
    const price = new Decimal(input.price);
    checkPrice(price);
    if (!input.reason.trim())
      throw invalid('reason', 'required', 'give a reason for a manual base price');
    await inTransaction(this.db, async (tx) => {
      await this.lockInTx(tx);
      const before =
        (await this.prices.inForce([productId], businessDate(), tx)).get(productId)
          ?.warehousePrice ?? null;
      const [state] = await tx
        .select()
        .from(basePriceStates)
        .where(eq(basePriceStates.productId, productId));
      if (
        (before?.toFixed(0) ?? null) !== input.expectedPrice ||
        (state?.lastEventId ?? null) !== input.expectedEventId
      )
        throw stale();
      await this.writeBaseInTx(tx, ctx, productId, price);
      await this.recordManual(tx, ctx, productId, before, price, input.reason.trim());
    });
    return this.baseView(ctx, productId);
  }

  /** Observes legacy price dialogs/imports as manual changes too, in their own transaction. */
  async manualInTx(
    tx: Tx,
    actor: Actor,
    productId: number,
    before: Decimal | null,
    after: Decimal | null,
    validFrom = businessDate(),
  ): Promise<void> {
    if (samePrice(before, after)) return;
    await this.recordManual(tx, actor, productId, before, after, null, validFrom);
  }

  private async recordManual(
    tx: Tx,
    actor: Actor,
    productId: number,
    before: Decimal | null,
    after: Decimal | null,
    reason: string | null,
    validFrom = businessDate(),
  ): Promise<void> {
    // A reverted import may remove current price terms. Keep the watermark blocked even then.
    const [event] = await tx
      .insert(basePriceEvents)
      .values({
        productId,
        kind: 'MANUAL',
        reason,
        oldBasePrice: before,
        newBasePrice: after,
        createdBy: actorUserId(actor),
        validFrom,
      })
      .returning();
    const [previous] = await tx
      .select()
      .from(basePriceStates)
      .where(eq(basePriceStates.productId, productId));
    const values = {
      source:
        validFrom > businessDate()
          ? (previous?.source ?? ('LEGACY' as const))
          : ('MANUAL' as const),
      manualAfterReceipt: true,
      ...(event ? { lastEventId: event.id } : {}),
    };
    await tx
      .insert(basePriceStates)
      .values({ productId, ...values })
      .onConflictDoUpdate({ target: basePriceStates.productId, set: values });
    await this.audit.record(tx, actor, {
      action: 'UPDATE',
      entity: 'base_price_events',
      entityId: productId,
      after: { eventId: event?.id ?? null, source: 'MANUAL' },
    });
  }

  /**
   * A receipt's supplier prices become base prices or wait for review at the accountant's first
   * price check (FIRST_PRICED, ADR-0384) and after an edit of the receipt since (REVISED,
   * ADR-0363); an edit before that check prices nothing. Receipts posted before ADR-0384 did it at
   * their posting (POST) and only follow a changed price here. The order of the receipts is the
   * order of their postings, whichever is checked first.
   * REVISED works a product only when the supplier's price really changed. The new event replaces
   * the receipt's earlier one as the product's latest, so «Үнэ хянах» shows the corrected price. A
   * product the edit added is priced as at a posting. Once a person has set the price, a changed
   * receipt price never changes it by itself: it waits for a person again (RECEIPT_REPRICED,
   * ADR-0368); so does a raise a later price check brings. When a later receipt holds the product, the change is only written down
   * (LATER_RECEIPT): the later receipt's price stands.
   */
  async applyInTx(tx: Tx, actor: Actor, facts: SupplierReceiptPricingFacts): Promise<void> {
    await this.lockInTx(tx);
    if (
      facts.phase === 'REVISED' &&
      (await this.receiptPrices.awaitsPriceCheck(facts.receiptId, tx)) &&
      !(await this.pricedInTx(tx, facts.receiptId))
    )
      return;
    if (facts.phase === 'REVISED') await this.removedInTx(tx, actor, facts);
    const [currentRule] = await tx
      .select()
      .from(supplierPriceRules)
      .where(eq(supplierPriceRules.supplierId, facts.supplierId));
    const productIds = [
      ...new Set(facts.lines.filter((l) => l.qtyBase.gt(0)).map((l) => l.productId)),
    ].sort((a, b) => a - b);
    const products = new Map((await this.catalog.getMany(productIds, tx)).map((p) => [p.id, p]));
    // Each product's own line of the supplier's rules: its own, its category's, or «all» (ADR-0286).
    const resolved: ReadonlyMap<number, ResolvedMarkupRule | null> = currentRule?.enabled
      ? await this.markupRules.resolveMany(facts.supplierId, productIds, tx)
      : new Map();
    const priced: number[] = [];
    const summary: {
      receiptId: number;
      receiptNumber: string;
      changes: ReceiptPriceChanges['changes'][number][];
      warnings: ReceiptPriceChanges['warnings'][number][];
    } = {
      receiptId: facts.receiptId,
      receiptNumber: facts.receiptNumber,
      changes: [],
      warnings: [],
    };
    for (const productId of productIds) {
      const [done] = await tx
        .select({ id: basePriceEvents.id })
        .from(basePriceEvents)
        .where(
          and(
            eq(basePriceEvents.productId, productId),
            eq(basePriceEvents.receiptId, facts.receiptId),
            eq(basePriceEvents.phase, facts.phase),
          ),
        )
        .limit(1);
      if (done && facts.phase !== 'REVISED') continue;
      const [previous] = await tx
        .select()
        .from(basePriceStates)
        .where(eq(basePriceStates.productId, productId));
      const before =
        (await this.prices.inForce([productId], businessDate(), tx)).get(productId)
          ?.warehousePrice ?? null;
      // This receipt still holds the product's price, or the product is new on it.
      const holds = previous?.lastReceiptId === facts.receiptId;
      const replaced =
        !holds &&
        facts.phase !== 'POST' &&
        previous?.lastReceiptPostedAt != null &&
        previous.lastReceiptPostedAt > facts.postedAt;
      // A person (or a price list) set the price since: the receipt no longer changes it by itself.
      const personSet =
        facts.phase !== 'POST' &&
        holds &&
        (previous?.manualAfterReceipt === true ||
          !samePrice(before, previous?.postingPrice ?? null));
      const asPosting = facts.phase === 'POST' || !holds;
      // A person priced the product between the goods' arrival and the price check: theirs stands.
      const pricedSince =
        asPosting && facts.phase !== 'POST' && !replaced
          ? await this.pricedByPersonSinceInTx(tx, productId, facts.postedAt)
          : false;
      const line = resolved.get(productId) ?? null;
      const rule = asPosting
        ? currentRule?.enabled && line
          ? {
              markupPct: line.markupPct,
              markupAmount: line.markupAmount,
              rounding: line.rounding,
              version: currentRule.version,
            }
          : null
        : previous &&
            previous.receiptMarkupPct !== null &&
            previous.receiptMarkupAmount !== null &&
            previous.receiptRounding
          ? {
              markupPct: previous.receiptMarkupPct,
              markupAmount: previous.receiptMarkupAmount,
              rounding: previous.receiptRounding,
              version: previous.receiptRuleVersion,
            }
          : null;
      const lines = facts.lines.filter((l) => l.productId === productId && l.qtyBase.gt(0));
      const known = lines.flatMap((l) =>
        l.printedUnitPriceBase === null ? [] : [l.printedUnitPriceBase],
      );
      let reason: SkipReason | null =
        rule === null
          ? 'RULE_NOT_CONFIGURED'
          : known.length !== lines.length
            ? 'PRINTED_PRICE_MISSING'
            : lines.some((line) => !samePrintedPrice(lines[0], line))
              ? 'PRINTED_PRICE_CONFLICT'
              : null;
      let next: Decimal | null = null;
      const printed = known[0] ?? null;
      const onePrice =
        known.length === lines.length && lines.every((one) => samePrintedPrice(lines[0], one));
      if (facts.phase !== 'POST') {
        // A supplier's price as the receipt's last event has it (an edit of the count alone, a
        // price check that changed nothing) writes nothing; the first costing still writes its
        // event while nobody has answered the posting's.
        const [found] = await tx
          .select({ event: basePriceEvents, answered: priceReviews.eventId })
          .from(basePriceEvents)
          .leftJoin(priceReviews, eq(priceReviews.eventId, basePriceEvents.id))
          .where(
            and(
              eq(basePriceEvents.productId, productId),
              eq(basePriceEvents.receiptId, facts.receiptId),
            ),
          )
          .orderBy(desc(basePriceEvents.id))
          .limit(1);
        const last = found?.event;
        if (
          (facts.phase === 'REVISED' || replaced || personSet || found?.answered != null) &&
          last &&
          last.reason !== 'PRINTED_PRICE_MISSING' &&
          last.reason !== 'PRINTED_PRICE_CONFLICT' &&
          (reason === null || reason === 'RULE_NOT_CONFIGURED') &&
          onePrice &&
          samePrintedPrice(lines[0], {
            receiptLineId: 0,
            productId,
            qtyBase: new Decimal(0),
            printedUnitPriceBase:
              last.printedUnitPriceBase === null ? null : new Decimal(last.printedUnitPriceBase),
            printedPriceAmount: last.printedPriceAmount,
            printedPriceQtyBase: last.printedPriceQtyBase,
          })
        )
          continue;
        // A first costing of a receipt that no longer decides the price: only one clear price counts.
        if (facts.phase === 'FIRST_PRICED' && (replaced || personSet) && !onePrice) continue;
      }
      if (replaced) {
        if (onePrice) await this.replacedInTx(tx, actor, facts, productId, before, lines[0]);
        continue;
      }
      if (reason === null && printed && rule) {
        const reference = lines[0];
        const candidate =
          reference?.printedPriceAmount != null && reference.printedPriceQtyBase != null
            ? markedUpRatioPrice(
                reference.printedPriceAmount,
                reference.printedPriceQtyBase,
                rule.markupPct,
                rule.markupAmount,
                rule.rounding,
              )
            : markedUpPrice(printed, rule.markupPct, rule.markupAmount, rule.rounding);
        if (!candidate.isFinite() || !candidate.gt(0) || candidate.gt(MAX_PRICE))
          reason = 'PRICE_OUT_OF_RANGE';
        else next = candidate;
      }
      // A price the receipt would lower waits for a person's review (ADR-0307, owner 2026-12-08
      // «Бүх орлогод»): the proposal is kept on the event, today's price stays.
      let proposed: Decimal | null = null;
      if (next && before && next.lt(before)) {
        proposed = next;
        next = null;
        reason = 'PRICE_DECREASE';
      } else if (next && (personSet || pricedSince || facts.recheck) && !samePrice(next, before)) {
        proposed = next;
        next = null;
        reason = 'RECEIPT_REPRICED';
      }
      const manual =
        previous?.source === 'MANUAL' ||
        previous?.manualAfterReceipt === true ||
        (previous !== undefined && !samePrice(before, previous.postingPrice));
      if (next) {
        // The supermarket's part of the line reaches the tills through a price profile (ADR-0286).
        const profileId = line ? await this.markupRules.profileIdForInTx(tx, actor, line) : null;
        await this.writeBaseInTx(tx, actor, productId, next, profileId);
        priced.push(productId);
      }
      const [event] = await tx
        .insert(basePriceEvents)
        .values({
          productId,
          kind: next ? 'RECEIPT' : 'SKIPPED',
          phase: facts.phase,
          reason,
          oldBasePrice: before,
          newBasePrice: next ?? proposed,
          // Kept without a rule too: the price review shows what the supplier charged (ADR-0307).
          printedUnitPriceBase: printed ? printed.toFixed() : null,
          printedPriceAmount: lines[0]?.printedPriceAmount ?? null,
          printedPriceQtyBase:
            lines[0]?.printedPriceAmount == null ? null : (lines[0]?.printedPriceQtyBase ?? null),
          ruleSnapshot: rule
            ? {
                supplierId: facts.supplierId,
                ruleId: line?.ruleId ?? null,
                scope: line?.scope ?? null,
                version: rule.version,
                markupPct: rule.markupPct.toFixed(),
                markupAmount: rule.markupAmount.toFixed(0),
                rounding: rule.rounding,
              }
            : null,
          overrodeManual: next !== null && manual,
          receiptId: facts.receiptId,
          receiptNumber: facts.receiptNumber,
          createdBy: actorUserId(actor),
          validFrom: businessDate(),
        })
        .returning();
      if (!event) throw new Error('base price event insert returned no row');
      const watermark = asPosting
        ? {
            lastReceiptId: facts.receiptId,
            lastReceiptPostedAt: facts.postedAt,
            manualAfterReceipt: pricedSince,
            receiptRuleVersion: rule?.version ?? null,
            receiptMarkupPct: rule?.markupPct ?? null,
            receiptMarkupAmount: rule?.markupAmount ?? null,
            receiptRounding: rule?.rounding ?? null,
          }
        : {};
      const values = {
        ...watermark,
        source: next ? ('RECEIPT' as const) : (previous?.source ?? ('LEGACY' as const)),
        lastEventId: event.id,
        // Kept after a person's price, so the next change of the receipt waits too.
        ...(personSet ? {} : { postingPrice: next ?? before }),
        receiptApplied: next !== null,
      };
      await tx
        .insert(basePriceStates)
        .values({ productId, ...values })
        .onConflictDoUpdate({ target: basePriceStates.productId, set: values });
      const product = products.get(productId);
      if (next && (!samePrice(before, next) || manual))
        summary.changes.push({
          eventId: event.id,
          productId,
          sku: product?.sku ?? '',
          name: product?.name ?? '',
          oldBasePrice: before?.toFixed(0) ?? null,
          newBasePrice: next.toFixed(0),
          overrodeManual: manual,
        });
      if (
        reason &&
        reason !== 'RULE_NOT_CONFIGURED' &&
        reason !== 'PRICE_DECREASE' &&
        reason !== 'RECEIPT_REPRICED' &&
        rule
      )
        summary.warnings.push({
          eventId: event.id,
          productId,
          sku: product?.sku ?? '',
          name: product?.name ?? '',
          reason,
        });
      await this.audit.record(tx, actor, {
        action: next ? 'UPDATE' : 'SKIP',
        entity: 'base_price_events',
        entityId: productId,
        after: { eventId: event.id, receiptId: facts.receiptId, phase: facts.phase, reason },
      });
    }
    // A new product a rule has just priced is ready for sale at once (ADR-0287 #2); a product
    // that lacks something else (its whole pack) keeps waiting, as with any other price.
    if (priced.length > 0) await this.readiness.completeManyInTx(tx, actor, priced);
    if (summary.changes.length + summary.warnings.length > 0 && this.notifier)
      await this.notifier.notifyInTx(tx, actor, summary);
  }

  /**
   * A person's own price since `since`: not the supplier's lines worked out again, nor an answer in
   * the price review, which is about an earlier receipt.
   */
  private async pricedByPersonSinceInTx(tx: Tx, productId: number, since: Date): Promise<boolean> {
    const [event] = await tx
      .select({ id: basePriceEvents.id })
      .from(basePriceEvents)
      .where(
        and(
          eq(basePriceEvents.productId, productId),
          eq(basePriceEvents.kind, 'MANUAL'),
          isNotNull(basePriceEvents.createdBy),
          gt(basePriceEvents.createdAt, since),
          sql`${basePriceEvents.reason} IS DISTINCT FROM ${RULE_CHANGE_REASON}`,
          sql`${basePriceEvents.reason} IS DISTINCT FROM ${PRICE_REVIEW_REASON}`,
        ),
      )
      .limit(1);
    return event !== undefined;
  }

  /** A changed price of a receipt a later one replaced: history only, the state stays. */
  private async replacedInTx(
    tx: Tx,
    actor: Actor,
    facts: SupplierReceiptPricingFacts,
    productId: number,
    before: Decimal | null,
    line: SupplierReceiptPricingFacts['lines'][number] | undefined,
  ): Promise<void> {
    const [event] = await tx
      .insert(basePriceEvents)
      .values({
        productId,
        kind: 'SKIPPED',
        phase: facts.phase,
        reason: LATER_RECEIPT_REASON,
        oldBasePrice: before,
        newBasePrice: null,
        printedUnitPriceBase: line?.printedUnitPriceBase?.toFixed() ?? null,
        printedPriceAmount: line?.printedPriceAmount ?? null,
        printedPriceQtyBase:
          line?.printedPriceAmount == null ? null : (line.printedPriceQtyBase ?? null),
        receiptId: facts.receiptId,
        receiptNumber: facts.receiptNumber,
        createdBy: actorUserId(actor),
        validFrom: businessDate(),
      })
      .returning({ id: basePriceEvents.id });
    await this.audit.record(tx, actor, {
      action: 'SKIP',
      entity: 'base_price_events',
      entityId: productId,
      after: {
        eventId: event?.id ?? null,
        receiptId: facts.receiptId,
        phase: facts.phase,
        reason: LATER_RECEIPT_REASON,
      },
    });
  }

  /**
   * Products an edit took off the receipt (ADR-0363): while the receipt's own event is still the
   * product's latest, an event without a price follows it, so nothing waits in the review for
   * goods the receipt no longer has. The price in force stays.
   */
  private async removedInTx(
    tx: Tx,
    actor: Actor,
    facts: SupplierReceiptPricingFacts,
  ): Promise<void> {
    const productIds = [...new Set(facts.removedProductIds ?? [])].sort((a, b) => a - b);
    for (const productId of productIds) {
      const [latest] = await tx
        .select({ event: basePriceEvents })
        .from(basePriceStates)
        .innerJoin(basePriceEvents, eq(basePriceEvents.id, basePriceStates.lastEventId))
        .where(eq(basePriceStates.productId, productId));
      if (
        !latest ||
        latest.event.receiptId !== facts.receiptId ||
        latest.event.reason === RECEIPT_LINE_REMOVED_REASON
      )
        continue;
      const before =
        (await this.prices.inForce([productId], businessDate(), tx)).get(productId)
          ?.warehousePrice ?? null;
      const [event] = await tx
        .insert(basePriceEvents)
        .values({
          productId,
          kind: 'SKIPPED',
          phase: 'REVISED',
          reason: RECEIPT_LINE_REMOVED_REASON,
          oldBasePrice: before,
          newBasePrice: null,
          receiptId: facts.receiptId,
          receiptNumber: facts.receiptNumber,
          createdBy: actorUserId(actor),
          validFrom: businessDate(),
        })
        .returning({ id: basePriceEvents.id });
      if (!event) throw new Error('base price event insert returned no row');
      await tx
        .update(basePriceStates)
        .set({ lastEventId: event.id })
        .where(eq(basePriceStates.productId, productId));
      await this.audit.record(tx, actor, {
        action: 'SKIP',
        entity: 'base_price_events',
        entityId: productId,
        after: {
          eventId: event.id,
          receiptId: facts.receiptId,
          phase: facts.phase,
          reason: RECEIPT_LINE_REMOVED_REASON,
        },
      });
    }
  }

  /** «Одоо дахин бодох»: `repriceSupplierNowInTx` in its own transaction. */
  async repriceSupplierNow(
    ctx: AuthContext,
    supplierId: number,
  ): Promise<{ changed: number; unchanged: number }> {
    await this.suppliers.get(supplierId);
    return inTransaction(this.db, (tx) => this.repriceSupplierNowInTx(tx, ctx, supplierId));
  }

  /**
   * After the supplier's lines changed (ADR-0287 #6): every product whose latest priced receipt
   * is this supplier's gets today the price its line makes of that receipt's printed price. A
   * product another supplier's receipt priced since, or that no line covers, is left alone; each
   * real change is one MANUAL event with the reason RULE_CHANGE.
   */
  async repriceSupplierNowInTx(
    tx: Tx,
    actor: Actor,
    supplierId: number,
  ): Promise<{ changed: number; unchanged: number }> {
    await this.lockInTx(tx);
    const last = await this.receiptPrices.lastOfSupplier(supplierId, tx);
    const productIds = [...last.keys()].sort((a, b) => a - b);
    const lines = await this.markupRules.resolveMany(supplierId, productIds, tx);
    const today = businessDate();
    const terms = await this.prices.inForce(productIds, today, tx);
    const priced: number[] = [];
    let changed = 0;
    let unchanged = 0;
    for (const productId of productIds) {
      const line = lines.get(productId) ?? null;
      const received = last.get(productId);
      if (!line || !received) continue;
      const [previous] = await tx
        .select()
        .from(basePriceStates)
        .where(eq(basePriceStates.productId, productId));
      // Another supplier's later receipt owns the price.
      if (previous?.lastReceiptId != null && previous.lastReceiptId !== received.receiptId)
        continue;
      const next = markedUpRatioPrice(
        received.amount,
        received.qtyBase,
        line.markupPct,
        line.markupAmount,
        line.rounding,
      );
      if (!next.isFinite() || !next.gt(0) || next.gt(MAX_PRICE)) continue;
      const current = terms.get(productId);
      const before = current?.warehousePrice ?? null;
      const profileId = await this.markupRules.profileIdForInTx(tx, actor, line);
      if (samePrice(before, next) && (profileId === null || profileId === current?.profileId)) {
        unchanged += 1;
        continue;
      }
      await this.writeBaseInTx(tx, actor, productId, next, profileId);
      priced.push(productId);
      const [event] = await tx
        .insert(basePriceEvents)
        .values({
          productId,
          kind: 'MANUAL',
          reason: RULE_CHANGE_REASON,
          oldBasePrice: before,
          newBasePrice: next,
          ruleSnapshot: {
            supplierId,
            ruleId: line.ruleId,
            scope: line.scope,
            version: line.version,
            markupPct: line.markupPct.toFixed(),
            markupAmount: line.markupAmount.toFixed(0),
            rounding: line.rounding,
            receiptId: received.receiptId,
          },
          createdBy: actorUserId(actor),
          validFrom: today,
        })
        .returning();
      if (!event) throw new Error('base price event insert returned no row');
      const values = {
        source: previous?.lastReceiptId != null ? ('RECEIPT' as const) : ('MANUAL' as const),
        lastEventId: event.id,
        postingPrice: next,
        manualAfterReceipt: false,
      };
      await tx
        .insert(basePriceStates)
        .values({ productId, ...values })
        .onConflictDoUpdate({ target: basePriceStates.productId, set: values });
      if (!samePrice(before, next)) changed += 1;
      else unchanged += 1;
    }
    if (priced.length > 0) {
      await this.readiness.completeManyInTx(tx, actor, priced);
      await this.audit.record(tx, actor, {
        action: 'UPDATE',
        entity: 'supplier_price_rules',
        entityId: supplierId,
        after: { repriced: priced.length, changed },
      });
    }
    return { changed, unchanged };
  }

  /** Each receipt's supplier, for the price review (ADR-0307). */
  supplierOfReceipts(receiptIds: readonly number[]): Promise<Map<number, number>> {
    return this.receiptPrices.suppliersOf(receiptIds);
  }

  /**
   * A reviewed receipt price put in force (ADR-0307): the warehouse price from today with the
   * supplier line's supermarket profile when its rules cover the product, a MANUAL event with the
   * reason PRICE_REVIEW, and a waiting product completed. Takes the pricing gate; the caller has
   * checked that the review still stands.
   */
  async putReviewedPriceInTx(
    tx: Tx,
    actor: Actor,
    productId: number,
    price: Decimal,
    supplierId: number | null,
    /** «Өөр үнэ» with a chosen price profile (owner 2026-12-17): wins over the supplier's rule. */
    chosenProfileId: number | null = null,
  ): Promise<void> {
    checkPrice(price);
    const before =
      (await this.prices.inForce([productId], businessDate(), tx)).get(productId)?.warehousePrice ??
      null;
    let profileId: number | null = chosenProfileId;
    if (profileId === null && supplierId !== null) {
      const [header] = await tx
        .select({ enabled: supplierPriceRules.enabled })
        .from(supplierPriceRules)
        .where(eq(supplierPriceRules.supplierId, supplierId));
      const line = header?.enabled
        ? ((await this.markupRules.resolveMany(supplierId, [productId], tx)).get(productId) ?? null)
        : null;
      if (line) profileId = await this.markupRules.profileIdForInTx(tx, actor, line);
    }
    await this.writeBaseInTx(tx, actor, productId, price, profileId);
    await this.recordManual(tx, actor, productId, before, price, PRICE_REVIEW_REASON);
    await this.readiness.completeManyInTx(tx, actor, [productId]);
  }

  private async writeBaseInTx(
    tx: Tx,
    actor: Actor,
    productId: number,
    price: Decimal,
    ruleProfileId: number | null = null,
  ): Promise<void> {
    const today = businessDate();
    const current = (await this.prices.inForce([productId], today, tx)).get(productId);
    const [active] = await tx
      .select({ validTo: productPrices.validTo })
      .from(productPrices)
      .where(
        and(
          eq(productPrices.productId, productId),
          inForceSql(productPrices.validFrom, productPrices.validTo, today),
        ),
      )
      .limit(1);
    const profileId =
      ruleProfileId ??
      current?.profileId ??
      (await this.profiles.ensureNeutralInTx(tx, actor, today));
    const units = (await this.units.currentUnits([productId], tx)).get(productId) ?? [];
    const wholeUomId =
      current?.wholeUomId ??
      defaultWholeUomId(
        units.map((u) => ({ uomId: u.uomId, uomCode: u.uomCode, isBase: u.isBase })),
      ) ??
      units.find((u) => !u.isBase)?.uomId ??
      null;
    // Receipt-derived base owns the coming timeline until a later explicit change or receipt.
    await tx
      .update(productPrices)
      .set({ validTo: productPrices.validFrom })
      .where(
        and(
          eq(productPrices.productId, productId),
          gt(productPrices.validFrom, today),
          or(
            sql`${productPrices.validTo} IS NULL`,
            gt(productPrices.validTo, productPrices.validFrom),
          ),
        ),
      );
    await this.prices.setInTx(
      tx,
      actor,
      { productId, validFrom: today, warehousePrice: price, profileId, wholeUomId },
      'SUPPLIER',
      active?.validTo != null,
    );
  }
}

function checkRule(input: RuleInput): void {
  const pct = new Decimal(input.markupPct),
    amount = new Decimal(input.markupAmount);
  if (!pct.isFinite() || pct.lt(0) || pct.gt('999.99') || pct.decimalPlaces() > 2)
    throw invalid('markupPct', 'range', 'a percentage from zero to 999.99');
  if (!amount.isFinite() || amount.lt(0) || amount.gt(MAX_PRICE) || !amount.isInteger())
    throw invalid('markupAmount', 'wholeMnt', 'nonnegative whole MNT');
  if (!PRICE_ROUNDINGS.includes(input.rounding))
    throw invalid('rounding', 'enum', 'a supported price rounding');
}

function checkPrice(value: Decimal): void {
  if (!value.isFinite() || !value.gt(0) || value.gt(MAX_PRICE) || !value.isInteger())
    throw invalid('price', 'wholeMnt', 'positive whole MNT');
}

function samePrice(a: Decimal | null, b: Decimal | null): boolean {
  return a === null || b === null ? a === b : a.eq(b);
}

function samePrintedPrice(
  a: SupplierReceiptPricingFacts['lines'][number] | undefined,
  b: SupplierReceiptPricingFacts['lines'][number],
): boolean {
  if (!a) return false;
  if (
    a.printedPriceAmount != null &&
    a.printedPriceQtyBase != null &&
    b.printedPriceAmount != null &&
    b.printedPriceQtyBase != null
  ) {
    return a.printedPriceAmount
      .times(b.printedPriceQtyBase)
      .eq(b.printedPriceAmount.times(a.printedPriceQtyBase));
  }
  return samePrice(a.printedUnitPriceBase, b.printedUnitPriceBase);
}
function stale(): AppError {
  return new AppError('CONFLICT', 'pricing changed; review the current values before saving', {
    reason: 'PRICE_VERSION',
  });
}
function eventDto(row: EventRow, sku: string, name: string, ctx: AuthContext): BasePriceEventDto {
  return {
    id: row.id,
    productId: row.productId,
    sku,
    name,
    kind: row.kind,
    reason: row.reason,
    oldBasePrice: row.oldBasePrice?.toFixed(0) ?? null,
    newBasePrice: row.newBasePrice?.toFixed(0) ?? null,
    overrodeManual: row.overrodeManual,
    receiptId: row.receiptId,
    receiptNumber: row.receiptNumber,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
    validFrom: row.validFrom,
    ...(ctx.permissions.has('inventory.costs.manage')
      ? { printedUnitPriceBase: row.printedUnitPriceBase }
      : {}),
  };
}
