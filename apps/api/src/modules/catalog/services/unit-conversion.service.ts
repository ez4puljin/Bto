import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { isValidEnteredQty, toBase } from '@tugeel/shared/units';
import { and, asc, desc, eq, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { idIn } from '../../../common/db/days';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { AppError } from '../../../common/errors/app-error';
import { productUnits, uoms } from '../schema';
import { notFound } from './support';

/** What a document line stores (ADR-0008 #2): the unit, its factor at that moment and the base quantity. */
export interface ConvertedQty {
  productId: number;
  unitId: number;
  factorSnapshot: Decimal;
  qtyBase: Decimal;
}

/** A unit as document lines show it: its name and factor, current or superseded. */
export interface UnitInfo {
  unitId: number;
  productId: number;
  uomId: number;
  /** The system unit of measure's code (PCS, BLOCK, BOX, KG); null for a custom one. */
  uomCode: string | null;
  uomName: string;
  factorToBase: Decimal;
  isBase: boolean;
  current: boolean;
}

/** What an order line still waiting in a superseded unit is ordered in now (ADR-0433). */
export interface RenewedUnit {
  unitId: number;
  factorToBase: Decimal;
  /** How many of the new unit one of the old unit is: 1 for a pack whose count changed. */
  perOld: Decimal;
}

/** Entered quantities to base units for document lines (inventory, sales, procurement). */
@Injectable()
export class UnitConversionService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * Refuses superseded or retired units (UNIT_SUPERSEDED) and quantities that are not exact in base
   * units or not whole pieces (UNIT_FACTOR_INEXACT).
   */
  async toBase(
    unitId: number,
    enteredQty: Decimal,
    executor: Db | Tx = this.db,
  ): Promise<ConvertedQty> {
    const [converted] = await this.toBaseMany([{ unitId, qty: enteredQty }], executor);
    if (!converted) throw notFound('product unit', unitId);
    return converted;
  }

  /**
   * `toBase` of a whole document in one read, in the lines' order (an order may hold thousands);
   * the first line that is refused names the refusal.
   */
  async toBaseMany(
    lines: readonly { unitId: number; qty: Decimal }[],
    executor: Db | Tx = this.db,
  ): Promise<ConvertedQty[]> {
    if (lines.length === 0) return [];
    const rows = await executor
      .select({
        id: productUnits.id,
        productId: productUnits.productId,
        factorToBase: productUnits.factorToBase,
        supersededAt: productUnits.supersededAt,
        baseFractional: sql<boolean>`(SELECT u.fractional FROM product_units b JOIN uoms u ON u.id = b.uom_id
          WHERE b.product_id = product_units.product_id AND b.is_base)`,
      })
      .from(productUnits)
      .where(idIn(productUnits.id, [...new Set(lines.map((line) => line.unitId))]));
    const units = new Map(rows.map((row) => [row.id, row]));
    return lines.map(({ unitId, qty }) => {
      const unit = units.get(unitId);
      if (!unit) throw notFound('product unit', unitId);
      if (unit.supersededAt) {
        throw new AppError('UNIT_SUPERSEDED', `unit ${unitId} is no longer current`, {
          id: unitId,
        });
      }
      if (!isValidEnteredQty(qty, unit.factorToBase, unit.baseFractional)) {
        throw new AppError(
          'UNIT_FACTOR_INEXACT',
          `${qty.toString()} of unit ${unitId} is not exact`,
          { id: unitId },
        );
      }
      return {
        productId: unit.productId,
        unitId,
        factorSnapshot: unit.factorToBase,
        qtyBase: toBase(qty, unit.factorToBase),
      };
    });
  }

  /**
   * The units among these that are no longer current, each with what takes its place (ADR-0433):
   * the product's current unit of the same unit of measure (a box that holds 12 now is still the
   * box that was asked for), else, for a unit no longer sold, the base unit in as many pieces.
   */
  async renewals(
    unitIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, RenewedUnit>> {
    if (unitIds.length === 0) return new Map();
    const stale = await executor
      .select({
        id: productUnits.id,
        productId: productUnits.productId,
        uomId: productUnits.uomId,
        factorToBase: productUnits.factorToBase,
      })
      .from(productUnits)
      .where(
        and(idIn(productUnits.id, [...new Set(unitIds)]), isNotNull(productUnits.supersededAt)),
      );
    if (stale.length === 0) return new Map();
    const current = await executor
      .select({
        id: productUnits.id,
        productId: productUnits.productId,
        uomId: productUnits.uomId,
        factorToBase: productUnits.factorToBase,
        isBase: productUnits.isBase,
      })
      .from(productUnits)
      .where(
        and(
          idIn(productUnits.productId, [...new Set(stale.map((unit) => unit.productId))]),
          isNull(productUnits.supersededAt),
        ),
      );
    const renewed = new Map<number, RenewedUnit>();
    for (const old of stale) {
      const own = current.filter((unit) => unit.productId === old.productId);
      const same = own.find((unit) => unit.uomId === old.uomId);
      const next = same ?? own.find((unit) => unit.isBase);
      if (!next) continue;
      renewed.set(old.id, {
        unitId: next.id,
        factorToBase: next.factorToBase,
        perOld: same ? new Decimal(1) : old.factorToBase,
      });
    }
    return renewed;
  }

  /** Names and factors of units by id, superseded ones included (lines keep their unit). */
  async describe(
    unitIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, UnitInfo>> {
    if (unitIds.length === 0) return new Map();
    const rows = await executor
      .select({
        unitId: productUnits.id,
        productId: productUnits.productId,
        uomId: productUnits.uomId,
        uomCode: uoms.code,
        uomName: uoms.name,
        factorToBase: productUnits.factorToBase,
        isBase: productUnits.isBase,
        supersededAt: productUnits.supersededAt,
      })
      .from(productUnits)
      .innerJoin(uoms, eq(uoms.id, productUnits.uomId))
      .where(idIn(productUnits.id, unitIds));
    return new Map(
      rows.map(({ supersededAt, ...row }) => [
        row.unitId,
        { ...row, current: supersededAt === null },
      ]),
    );
  }

  /** The base unit of each product (counts and corrections are entered in base units). */
  async baseUnits(
    productIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, UnitInfo>> {
    if (productIds.length === 0) return new Map();
    const rows = await executor
      .select({ unitId: productUnits.id })
      .from(productUnits)
      .where(and(idIn(productUnits.productId, productIds), eq(productUnits.isBase, true)));
    const units = await this.describe(
      rows.map((row) => row.unitId),
      executor,
    );
    return new Map([...units.values()].map((unit) => [unit.productId, unit]));
  }

  /**
   * Each product's default purchase unit (`is_default_purchase`, current units only), its base unit
   * where none is marked: one statement for every product (the reorder window, ADR-0258).
   */
  async defaultPurchaseUnits(
    productIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, UnitInfo>> {
    if (productIds.length === 0) return new Map();
    const rows = await executor
      .selectDistinctOn([productUnits.productId], {
        unitId: productUnits.id,
        productId: productUnits.productId,
        uomId: productUnits.uomId,
        uomCode: uoms.code,
        uomName: uoms.name,
        factorToBase: productUnits.factorToBase,
        isBase: productUnits.isBase,
      })
      .from(productUnits)
      .innerJoin(uoms, eq(uoms.id, productUnits.uomId))
      .where(
        and(
          idIn(productUnits.productId, productIds),
          isNull(productUnits.supersededAt),
          or(eq(productUnits.isDefaultPurchase, true), eq(productUnits.isBase, true)),
        ),
      )
      .orderBy(asc(productUnits.productId), desc(productUnits.isDefaultPurchase));
    return new Map(rows.map((row) => [row.productId, { ...row, current: true }]));
  }

  /** The current units of each product, base first, then by factor (prices, counted boxes). */
  async currentUnits(
    productIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, UnitInfo[]>> {
    const result = new Map<number, UnitInfo[]>();
    if (productIds.length === 0) return result;
    const rows = await executor
      .select({ unitId: productUnits.id })
      .from(productUnits)
      .where(and(idIn(productUnits.productId, productIds), isNull(productUnits.supersededAt)))
      .orderBy(
        asc(productUnits.productId),
        desc(productUnits.isBase),
        asc(productUnits.factorToBase),
      );
    const units = await this.describe(
      rows.map((row) => row.unitId),
      executor,
    );
    for (const row of rows) {
      const unit = units.get(row.unitId);
      if (!unit) continue;
      result.set(unit.productId, [...(result.get(unit.productId) ?? []), unit]);
    }
    return result;
  }
}
