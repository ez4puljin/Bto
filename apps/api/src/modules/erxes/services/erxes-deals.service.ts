import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { CatalogService, UnitConversionService } from '../../catalog';
import { type AuthContext, UserNamesService } from '../../identity';
import { CustomersService } from '../../partners';
import { SalesOrderQueryService } from '../../sales';
import { attachmentUrl, dealUrl, personName, readDeal } from '../erxes-wire';
import {
  type ErxesDealStatus,
  erxesDeals,
  erxesPipelines,
  erxesSettings,
  type ErxesWaitIssue,
} from '../schema';
import { ERXES_DEFAULT_URL } from './erxes-settings-flow.service';

type DealRow = typeof erxesDeals.$inferSelect;

/** The Bto unit a deal's line became. */
export interface ErxesUnitChoice {
  productUnitId: number;
  productId: number;
  sku: string;
  productName: string;
  unitName: string;
}

export interface ErxesDealLine {
  erxesProductId: string | null;
  code: string | null;
  name: string | null;
  uom: string | null;
  quantity: string | null;
  unitPrice: string | null;
  discount: string | null;
  discountPercent: string | null;
  amount: string | null;
  /** The Bto unit the line became, or the one a person chose for it. */
  unit: ErxesUnitChoice | null;
}

export interface ErxesDealRow {
  id: number;
  erxesId: string;
  status: ErxesDealStatus;
  name: string | null;
  number: string | null;
  pipelineName: string | null;
  creatorName: string | null;
  erxesCreatedAt: Date | null;
  issues: ErxesWaitIssue[];
  orderId: number | null;
  lastTriedAt: Date | null;
  copiedAt: Date | null;
}

/** A deal whole, for the order panel's «Erxes» section. */
export interface ErxesDealView extends ErxesDealRow {
  /** Where the deal opens in erxes. */
  url: string;
  stageName: string | null;
  description: string | null;
  startDate: Date | null;
  closeDate: Date | null;
  /** The Bto user the creator was matched to; null: only the erxes name is known. */
  creatorUserId: number | null;
  creatorUserName: string | null;
  assigned: string[];
  labels: { name: string; color: string | null }[];
  customFields: { label: string; value: string }[];
  parties: {
    kind: 'COMPANY' | 'CUSTOMER';
    name: string | null;
    code: string | null;
    regNo: string | null;
    phones: string[];
  }[];
  lines: ErxesDealLine[];
  attachments: { name: string | null; url: string }[];
  /** The Bto customer of the order, or the one a person chose. */
  customer: { id: number; code: string; name: string } | null;
  /** The deal exactly as erxes answered. */
  raw: unknown;
}

/**
 * The deals the copy made while it ran (ADR-0218; stopped by ADR-0324): the deal an order was
 * copied from, whole, for the order panel. Read from Bto's rows only; erxes is never asked.
 */
@Injectable()
export class ErxesDealsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly names: UserNamesService,
    private readonly customers: CustomersService,
    private readonly catalog: CatalogService,
    private readonly units: UnitConversionService,
    private readonly orders: SalesOrderQueryService,
  ) {}

  /**
   * The deal an order was copied from, for the order panel; null for an order made in Bto. The
   * caller must see the order itself (404 otherwise, as the order's own route answers).
   */
  async ofOrder(ctx: AuthContext, orderId: number): Promise<ErxesDealView | null> {
    const [deal] = await this.db.select().from(erxesDeals).where(eq(erxesDeals.orderId, orderId));
    if (!deal) return null;
    await this.orders.detail(ctx, orderId);
    return this.view(deal);
  }

  // ---------------------------------------------------------------------------------------------

  private async view(deal: DealRow): Promise<ErxesDealView> {
    const facts = readDeal(deal.raw, Array.isArray(deal.products) ? deal.products : []);
    if (!facts) throw new Error(`erxes deal ${deal.id} holds no readable answer`);
    const [settings] = await this.db
      .select({ baseUrl: erxesSettings.baseUrl })
      .from(erxesSettings)
      .where(eq(erxesSettings.id, 1));
    const baseUrl = settings?.baseUrl ?? ERXES_DEFAULT_URL;
    const [pipeline] = await this.db
      .select({ name: erxesPipelines.name })
      .from(erxesPipelines)
      .where(eq(erxesPipelines.erxesId, deal.pipelineErxesId));
    const unitOf = { ...deal.choices.units, ...deal.matchedUnits };
    const unitIds = [...new Set(Object.values(unitOf))];
    const described = await this.units.describe(unitIds);
    const products = await this.catalog.getMany([
      ...new Set([...described.values()].map((unit) => unit.productId)),
    ]);
    const productOf = new Map(products.map((product) => [product.id, product]));
    const choiceOf = (erxesProductId: string | null): ErxesUnitChoice | null => {
      const unitId = erxesProductId === null ? undefined : unitOf[erxesProductId];
      const unit = unitId === undefined ? undefined : described.get(unitId);
      const product = unit ? productOf.get(unit.productId) : undefined;
      if (!unit || !product) return null;
      return {
        productUnitId: unit.unitId,
        productId: product.id,
        sku: product.sku,
        productName: product.name,
        unitName: unit.uomName,
      };
    };
    const customerId = deal.customerId ?? deal.choices.customerId ?? null;
    const [customer] = customerId === null ? [] : await this.customers.getMany([customerId]);
    const creatorUserName =
      deal.creatorUserId === null
        ? null
        : ((await this.names.namesOf([deal.creatorUserId])).get(deal.creatorUserId) ?? null);
    const labels = deal.fieldLabels ?? {};
    return {
      ...rowOf(deal, pipeline?.name ?? facts.pipelineName),
      url: dealUrl(baseUrl, facts),
      stageName: facts.stageName,
      description: facts.description,
      startDate: facts.startDate,
      closeDate: facts.closeDate,
      creatorUserId: deal.creatorUserId,
      creatorUserName,
      assigned: facts.assigned.flatMap((person) => personName(person) ?? []),
      labels: facts.labels,
      customFields: facts.customFields.map((field) => ({
        label: labels[field.fieldId] ?? field.fieldId,
        value: field.value,
      })),
      parties: facts.parties.map(({ kind, name, code, regNo, phones }) => ({
        kind,
        name,
        code,
        regNo,
        phones,
      })),
      lines: facts.lines.map((line) => ({
        erxesProductId: line.erxesProductId,
        code: line.code,
        name: line.name,
        uom: line.uom,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        discount: line.discount,
        discountPercent: line.discountPercent,
        amount: line.amount,
        unit: choiceOf(line.erxesProductId),
      })),
      attachments: facts.attachments.map((file) => ({
        name: file.name,
        url: attachmentUrl(baseUrl, file.url),
      })),
      customer: customer ? { id: customer.id, code: customer.code, name: customer.name } : null,
      raw: deal.raw,
    };
  }
}

function rowOf(deal: DealRow, pipelineName: string | null): ErxesDealRow {
  return {
    id: deal.id,
    erxesId: deal.erxesId,
    status: deal.status,
    name: deal.name,
    number: deal.number,
    pipelineName,
    creatorName: deal.creatorName,
    erxesCreatedAt: deal.erxesCreatedAt,
    issues: deal.issues,
    orderId: deal.orderId,
    lastTriedAt: deal.lastTriedAt,
    copiedAt: deal.copiedAt,
  };
}
