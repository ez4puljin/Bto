// Public API of the pricing module (docs/modules/pricing.md). Other modules import only this file;
// named exports only (ESLint G2 rejects `export *`).
export { PricingHttpModule, PricingModule } from './pricing.module';
export {
  type DiscountProgram,
  type DiscountProgramInput,
  DiscountProgramsService,
  PROGRAM_STATUSES,
  type ProgramStatus,
} from './services/discount-programs.service';
export {
  MAX_PRICE_CHANGES_PAGE,
  PRICE_CHANGE_CAUSES,
  type PriceChange,
  type PriceChangeCause,
  type PriceChangesQuery,
  PriceChangesService,
} from './services/price-changes.service';
export {
  type ImportProfile,
  type NewPriceProfile,
  type PriceProfile,
  type PriceProfileVersion,
  PriceProfilesService,
} from './services/price-profiles.service';
export {
  type DealBook,
  type OrderDealProgram,
  type ProductDeal,
  ProductDealsService,
} from './services/product-deals.service';
export {
  FIXED_SOURCE_PRICES,
  type FixedSourcePrices,
  type PackPrice,
  PriceQuoteService,
  type Quote,
  type QuotedLine,
  type QuotedPart,
  type QuoteRequest,
} from './services/price-quote.service';
export {
  type CurrentTerms,
  type PriceProblem,
  type PriceTerms,
  ProductPricesService,
  type ProductPriceView,
  type SetTermsInput,
  type ShopPrices,
  type TermsInForce,
  type TermsRestore,
  type TermsSnapshot,
  type WrittenTerms,
} from './services/product-prices.service';
export {
  MAX_SALE_READY,
  type SaleReadyResult,
  SaleReadinessService,
} from './services/sale-readiness.service';
export { ProgramTargetsService } from './services/program-targets.service';
// The quote's wire shape, reused by the customer app's own quote route (ADR-0082).
export { toQuoteDto } from './controllers/mappers';
export { QuoteDto, QuoteLineRequestDto } from './dto/pricing.dto';
export { SupplierPricingService } from './services/supplier-pricing.service';
export {
  PRICE_CHANGE_NOTIFIER,
  type PriceChangeNotifier,
  type ReceiptPriceChanges,
  PRICE_CONTEXT_WAREHOUSE,
  type PriceContextWarehouse,
} from './services/base-price-ports';
export {
  type ResolvedMarkupRule,
  SupplierMarkupRulesService,
} from './services/supplier-markup-rules.service';
