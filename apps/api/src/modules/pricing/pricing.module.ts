import { Module } from '@nestjs/common';
import { CatalogModule, UNIT_SUPERSEDED_HOOK } from '../catalog';
import { IdentityModule } from '../identity';
import {
  InventoryModule,
  RECEIPT_SALE_PRICES,
  SALE_PRICE_READER,
  SUPPLIER_RECEIPT_PRICES,
} from '../inventory';
import { PartnersModule } from '../partners';
import {
  DiscountProgramsController,
  PriceProfilesController,
  PricingController,
  ProductPricesController,
} from './controllers/pricing.controller';
import { DiscountProgramsService } from './services/discount-programs.service';
import { PriceChangesService } from './services/price-changes.service';
import { PriceProfilesService } from './services/price-profiles.service';
import { PriceQuoteService } from './services/price-quote.service';
import { PricingUnitsHook } from './services/pricing-units.hook';
import { ProductDealsService } from './services/product-deals.service';
import { ProductPricesService } from './services/product-prices.service';
import { ProgramTargetsService } from './services/program-targets.service';
import { IssueSalePricesHook } from './services/issue-sale-prices.hook';
import { ReceiptSalePricesHook } from './services/receipt-sale-prices.hook';
import { RevisedReceiptRepairService } from './services/revised-receipt-repair.service';
import { SaleReadinessService } from './services/sale-readiness.service';
import { SupplierPricingService } from './services/supplier-pricing.service';
import { PriceReviewsService } from './services/price-reviews.service';
import { PriceReviewsController } from './controllers/price-reviews.controller';
import { SupplierPricingController } from './controllers/supplier-pricing.controller';
import { BASE_PRICE_OBSERVER, SUPPLIER_MARKUP_RULES } from './services/base-price-ports';
import { SupplierMarkupController } from './controllers/supplier-markup.controller';
import { SupplierMarkupRulesService } from './services/supplier-markup-rules.service';

const CORE_SERVICES = [
  SupplierPricingService,
  SupplierMarkupRulesService,
  PriceReviewsService,
  DiscountProgramsService,
  PriceChangesService,
  PriceProfilesService,
  PriceQuoteService,
  ProductDealsService,
  ProductPricesService,
  ProgramTargetsService,
  RevisedReceiptRepairService,
  SaleReadinessService,
];

/**
 * Pricing services every process may use (the api now; orders and the price import next).
 * Binding catalog's UNIT_SUPERSEDED_HOOK here stops a superseded unit's discount programs in the
 * supersede transaction (catalog resolves the hook with ModuleRef, strict: false); binding
 * inventory's RECEIPT_SALE_PRICES puts a goods receipt's sale prices in force in its posting
 * transaction (ADR-0099 #5).
 */
@Module({
  imports: [IdentityModule, CatalogModule, PartnersModule, InventoryModule],
  providers: [
    ...CORE_SERVICES,
    { provide: BASE_PRICE_OBSERVER, useExisting: SupplierPricingService },
    { provide: SUPPLIER_RECEIPT_PRICES, useExisting: SupplierPricingService },
    { provide: SUPPLIER_MARKUP_RULES, useExisting: SupplierMarkupRulesService },
    PricingUnitsHook,
    { provide: UNIT_SUPERSEDED_HOOK, useExisting: PricingUnitsHook },
    ReceiptSalePricesHook,
    { provide: RECEIPT_SALE_PRICES, useExisting: ReceiptSalePricesHook },
    // A goods issue's «Хүнд тооцох» lines read the sale price in force at the send (ADR-0117 #3).
    IssueSalePricesHook,
    { provide: SALE_PRICE_READER, useExisting: IssueSalePricesHook },
  ],
  exports: CORE_SERVICES,
})
export class PricingModule {}

/** The HTTP side of pricing (api only). */
@Module({
  imports: [PricingModule],
  controllers: [
    SupplierPricingController,
    PriceReviewsController,
    SupplierMarkupController,
    ProductPricesController,
    PriceProfilesController,
    DiscountProgramsController,
    PricingController,
  ],
})
export class PricingHttpModule {}
