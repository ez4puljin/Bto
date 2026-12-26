import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  type PosSnapshot,
  type SnapshotProgram,
  tillSnapshotOverrides,
  quoteContextOf,
} from '@tugeel/shared/pos';
import { Decimal } from '@tugeel/shared/money';
import { applyLocationPricing, ordinaryBaseUnitPrice } from '@tugeel/shared/pricing';
import { businessDate } from '@tugeel/shared/time';
import { asc, eq } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { CatalogService, CategoriesService, TaxService } from '../../catalog';
import { HrSettingsService } from '../../hr';
import { POS_EXPIRY_OFFERS, type PosExpiryOffers } from '../expiry-offers';
import { OrgService, UserNamesService } from '../../identity';
import {
  DiscountProgramsService,
  PriceProfilesService,
  ProductPricesService,
  ProgramTargetsService,
  SupplierPricingService,
} from '../../pricing';
import { posCashiers, posCashierTills, posTills } from '../schema';
import type { EdgeNode } from './pos-edge-nodes.service';
import { PosPaymentTypesService } from './pos-payment-types.service';
import { PosQuickButtonsService } from './pos-quick-buttons.service';
import { PosReceiptTemplatesService } from './pos-receipt-templates.service';
import { PosSettingsService } from './pos-settings.service';
import { PosTillsService } from './pos-tills.service';

/**
 * What a store's edge needs to sell offline (ADR-0063 #2, ADR-0067): its node and tills (with the
 * pairing code hashes), the cashiers (PIN hashes, supervisors), every product ready for sale with
 * its units, barcodes, VAT rate and RETAIL price inputs, the price profiles and the RETAIL
 * programs in force today. One JSON document; its version is a hash of its content, so an edge
 * that already holds it gets only the version back. Built on every pull (one edge per store, once a
 * minute), so a pairing code or a PIN set in the office reaches the edge on its next pull.
 */
@Injectable()
export class PosSnapshotService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly categories: CategoriesService,
    private readonly tax: TaxService,
    private readonly prices: ProductPricesService,
    private readonly profiles: PriceProfilesService,
    private readonly programs: DiscountProgramsService,
    private readonly targets: ProgramTargetsService,
    private readonly names: UserNamesService,
    private readonly settings: PosSettingsService,
    private readonly quickButtons: PosQuickButtonsService,
    private readonly paymentTypes: PosPaymentTypesService,
    private readonly org: OrgService,
    private readonly tills: PosTillsService,
    private readonly receiptTemplates: PosReceiptTemplatesService,
    private readonly hr: HrSettingsService,
    private readonly moduleRef: ModuleRef,
    private readonly supplierPricing: SupplierPricingService,
  ) {}

  private expiry(): PosExpiryOffers {
    return this.moduleRef.get<PosExpiryOffers>(POS_EXPIRY_OFFERS, { strict: false });
  }

  forNode(node: EdgeNode): Promise<PosSnapshot> {
    return this.build(node);
  }

  private async build(node: EdgeNode): Promise<PosSnapshot> {
    // A conservative acknowledgement watermark: every offer balance is read after this instant.
    const generatedAt = new Date().toISOString();
    const today = businessDate();
    const settings = await this.settings.get();
    const company = await this.tax.companyRates(today);
    const catalogue = await this.catalog.posCatalogue();
    const terms = await this.prices.inForce(
      catalogue.map((product) => product.id),
      today,
    );
    const profileIds = [...new Set([...terms.values()].map((own) => own.profileId))];
    const values = await this.profiles.versionsInForce(profileIds, today);
    const programs: SnapshotProgram[] = [];
    // Every list in a stable order: the version is a hash of the content.
    const inForce = await this.programs.inForce('RETAIL', today);
    const sets = await this.targets.productSets(inForce);
    const sold = new Set(catalogue.map((product) => product.id));
    for (const program of inForce.sort((a, b) => a.id - b.id)) {
      const set = sets.get(program.id);
      programs.push({
        id: program.id,
        name: program.name,
        scope: program.scope,
        measure: program.measure,
        effect: program.effect,
        productId: program.productId,
        productUnitId: program.productUnitId,
        categoryIds:
          program.categoryId === null ? null : await this.categories.subtreeIds(program.categoryId),
        countUomId: program.countUomId,
        steps: program.steps.map((step) => ({
          threshold: step.threshold.toString(),
          value: step.value.toString(),
          ...(step.rule ? { rule: step.rule } : {}),
        })),
        // Only what a plan says: a snapshot without plans hashes as it did (ADR-0159).
        ...(set ? { productIds: [...set].filter((id) => sold.has(id)).sort((a, b) => a - b) } : {}),
        ...(program.priority ? { priority: true } : {}),
        ...(program.adjustKind === 'NONE'
          ? {}
          : { adjust: { kind: program.adjustKind, factor: String(program.adjustFactor) } }),
        ...(program.tillIds.length > 0 ? { tillIds: program.tillIds } : {}),
      });
    }
    const tillRows = await this.db.select().from(posTills).where(eq(posTills.edgeNodeId, node.id));
    const tillWarehouses = await this.org.warehouseNames([
      ...new Set(tillRows.map((till) => till.warehouseId)),
    ]);
    const locationPricing = new Map(
      await Promise.all(
        [...new Set(tillRows.map((till) => till.warehouseId))].map(
          async (warehouseId) =>
            [warehouseId, await this.supplierPricing.locationSettings(warehouseId)] as const,
        ),
      ),
    );
    const accessOf = new Map(
      await Promise.all(
        tillRows.map(async (till) => [till.id, await this.tills.accessOf(till.id)] as const),
      ),
    );
    // ADR-0289: each till's own payment types, active ones in the types' order (one query).
    const tillTypes = new Map<number, number[]>();
    for (const row of await this.tills.paymentTypeRows(tillRows.map((till) => till.id))) {
      if (row.status !== 'ACTIVE') continue;
      tillTypes.set(row.tillId, [...(tillTypes.get(row.tillId) ?? []), row.paymentTypeId]);
    }
    const paymentTypes = await this.paymentTypes.forSnapshot();
    const cashierRows = await this.db.select().from(posCashiers).orderBy(asc(posCashiers.userId));
    const photos = await this.hr.photoUrlsOf(cashierRows.map((row) => row.userId));
    const cashierTills = new Map<number, number[]>();
    for (const row of await this.db
      .select({ userId: posCashierTills.userId, tillId: posCashierTills.tillId })
      .from(posCashierTills)
      .orderBy(asc(posCashierTills.userId), asc(posCashierTills.tillId))) {
      cashierTills.set(row.userId, [...(cashierTills.get(row.userId) ?? []), row.tillId]);
    }
    const userIds = cashierRows.map((row) => row.userId);
    const users = await this.names.summariesOf(userIds);
    const supervisors = await this.names.holdersOf('pos.till.supervise', userIds);
    // ADR-0294: who is shown the void code on the till's own menu.
    const codeHolders = await this.names.holdersOf('pos.approval.codes', userIds);
    const body: Omit<PosSnapshot, 'version' | 'generatedAt'> = {
      businessDate: today,
      node: {
        id: node.id,
        code: node.code,
        name: node.name,
      },
      settings: {
        returnWindowDays: settings.returnWindowDays,
        snapshotIntervalSec: settings.snapshotIntervalSec,
        supervisorRequired: settings.supervisorRequired,
        receiptTitle: settings.receiptTitle,
        receiptFooter: settings.receiptFooter,
        ebarimtDistrictCode: settings.ebarimtDistrictCode,
        ebarimtClassificationCode: settings.ebarimtClassificationCode,
      },
      company: {
        name: null,
        vatPayer: company.vatPayer,
        vatRatePct: company.vatRatePct.toFixed(2),
      },
      tills: tillRows
        .sort((a, b) => a.code.localeCompare(b.code, 'mn'))
        .map((till) => ({
          id: till.id,
          code: till.code,
          name: till.name,
          warehouseId: till.warehouseId,
          ...(locationPricing.get(till.warehouseId)
            ? { locationPricing: locationPricing.get(till.warehouseId) }
            : {}),
          warehouseName: tillWarehouses.get(till.warehouseId) ?? null,
          cashierUserIds: [...(accessOf.get(till.id)?.cashiers ?? [])],
          supervisorUserIds: [...(accessOf.get(till.id)?.supervisors ?? [])],
          categoryIds: [...(accessOf.get(till.id)?.categories ?? [])],
          saleTemplateId: till.saleTemplateId,
          returnTemplateId: till.returnTemplateId,
          status: till.status,
          pairingCodeHash: till.pairingCodeHash,
          pairingExpiresAt: till.pairingExpiresAt?.toISOString() ?? null,
          // ADR-0289: only what the till overrides, so a snapshot without them keeps its version.
          ...tillSnapshotOverrides(till),
          ...(tillTypes.get(till.id)?.length ? { paymentTypeIds: tillTypes.get(till.id) } : {}),
        })),
      cashiers: cashierRows.flatMap((row) => {
        const user = users.get(row.userId);
        if (!user) return [];
        return [
          {
            userId: row.userId,
            fullName: user.fullName,
            status: row.status === 'ACTIVE' && user.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
            pinHash: row.pinHash,
            supervisor: supervisors.has(row.userId),
            ...(codeHolders.has(row.userId) ? { approvalCodes: true } : {}),
            tillIds: cashierTills.get(row.userId) ?? [],
            photoUrl: photos.get(row.userId) ?? null,
          } as const,
        ];
      }),
      products: catalogue.map((product) => {
        const own = terms.get(product.id);
        const rates = this.tax.ratesFor(product, company);
        return {
          id: product.id,
          sku: product.sku,
          name: product.name,
          categoryId: product.categoryId,
          vatRatePct: rates.vatRatePct.toFixed(2),
          ...(rates.cityTaxRatePct.gt(0)
            ? { cityTaxRatePct: rates.cityTaxRatePct.toFixed(2) }
            : {}),
          vatType: product.vatType,
          taxProductCode: product.taxProductCode,
          classificationCode: product.classificationCode,
          units: product.units.map((unit) => ({
            unitId: unit.unitId,
            uomId: unit.uomId,
            uomName: unit.uomName,
            factor: unit.factor.toString(),
            isBase: unit.isBase,
            barcodes: unit.barcodes,
            codes: unit.codes,
          })),
          terms:
            own && values.has(own.profileId)
              ? {
                  warehousePrice: own.warehousePrice.toFixed(2),
                  wholeUomId: own.wholeUomId,
                  profileId: own.profileId,
                }
              : null,
        };
      }),
      profiles: [...values.entries()]
        .sort(([a], [b]) => a - b)
        .map(([id, profile]) => ({
          id,
          looseMarkupPct: profile.looseMarkupPct.toString(),
          retailMarkupPct: profile.retailMarkupPct.toString(),
          retailBulkMinQty: profile.retailBulkMinQty?.toString() ?? null,
          retailBulkMarkupPct: profile.retailBulkMarkupPct?.toString() ?? null,
          rounding: profile.rounding,
          ...(profile.retailMarkupAmount && !profile.retailMarkupAmount.isZero()
            ? { retailMarkupAmount: profile.retailMarkupAmount.toString() }
            : {}),
          ...(profile.retailBulkDiscountPct
            ? { retailBulkDiscountPct: profile.retailBulkDiscountPct.toString() }
            : {}),
          ...(profile.retailRounding ? { retailRounding: profile.retailRounding } : {}),
          ...(profile.retailBulkRounding ? { retailBulkRounding: profile.retailBulkRounding } : {}),
        })),
      programs,
      quickGroups: await this.quickButtons.forSnapshot(),
      paymentTypes,
      receiptTemplates: await this.receiptTemplates.forSnapshot(),
      expiryOffers: (await this.expiry().snapshots(this.db, { channel: 'RETAIL' })).filter(
        (offer) =>
          tillRows.some(
            (till) => till.id === offer.contextId && till.warehouseId === offer.warehouseId,
          ),
      ),
    };
    const version = createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 20);
    const snapshot = { version, generatedAt, ...body };
    const quote = quoteContextOf(snapshot);
    const evidence = (snapshot.expiryOffers ?? []).flatMap((offer) => {
      if (offer.priceMode !== 'ORDINARY') return [];
      const till = snapshot.tills.find((row) => row.id === offer.contextId);
      if (!till) return [];
      const products = till.locationPricing
        ? applyLocationPricing(quote.products, till.locationPricing)
        : quote.products;
      const unitPrice = ordinaryBaseUnitPrice(
        {
          productId: offer.productId,
          unitId: offer.productUnitId,
          qty: new Decimal(1),
          qtyBase: new Decimal(1),
        },
        { list: 'RETAIL', products, programs: [] },
      );
      return unitPrice?.gt(0)
        ? [
            {
              nodeId: node.id,
              snapshotVersion: version,
              markdownId: offer.id,
              unitPrice: unitPrice.toFixed(2),
              issuedAt: new Date(generatedAt),
            },
          ]
        : [];
    });
    await this.expiry().rememberPrices(this.db, evidence);
    return snapshot;
  }
}
