// Public API of the sales module (docs/modules/sales.md). Other modules import only this file;
// named exports only (ESLint G2 rejects `export *`).
export { SalesHttpModule, SalesLiveModule, SalesModule } from './sales.module';
export { LiveStockHub, type LiveStockMessage, streamDuration } from './services/live-stock.hub';
export {
  type BackorderedLine,
  EXPIRY_SALE_POSTING,
  type ExpirySalePosting,
  CREDIT_CHECKER,
  type CreditChecker,
  type CreditCheckInput,
  DELIVERED_GOODS_USE,
  type DeliveredGoodsUse,
  type CreditDecision,
  ORDER_LISTENER,
  type OrderCancelledNotice,
  type OrderConfirmedNotice,
  type OrderListener,
  SALE_LISTENER,
  SALE_SINK,
  type SaleListener,
  type SaleInvoiceFacts,
  type SaleNotice,
  type SaleSink,
  type SaleEbarimtBuyer,
  type SaleSnapshot,
  type SoldLine,
  type SoldPart,
  TRANSFER_PAPER_PRINTER,
  type TransferPaperNotice,
  type TransferPaperPrinter,
  type TransferPaperTarget,
} from './hooks';
export {
  type CustomerOrderDetail,
  type CustomerOrderFilters,
  type CustomerOrderOrigin,
  type CustomerOrderPage,
  type CustomerOrderRow,
  type CustomerOrderStatus,
  CustomerOrdersService,
  type CustomerOrderTaker,
} from './services/customer-orders.service';
export {
  type Access,
  type PipelineRights,
  type PipelineView,
  SalesAccessService,
  type StageRights,
  type StageView,
} from './services/sales-access.service';
export {
  type BoardNode,
  type PipelineSummary,
  SalesBoardsService,
} from './services/sales-boards.service';
export {
  type OrderCard,
  type OrderDetail,
  type PaperFacts,
  type OrderFilters,
  type OrderLine,
  type OrderQuery,
  type OrderSummary,
  SalesOrderQueryService,
  type StageCards,
} from './services/sales-order-query.service';
// The reps' weekly rounds, read by the chat: a store's reps and a rep's stores (ADR-0224).
export { RepVisitsService } from './services/rep-visits.service';
export {
  type RepProduct,
  type RepProductQuery,
  type RepShopProduct,
  SalesRepShopService,
  type ShopScope,
} from './services/sales-rep-shop.service';
// The rep product's wire shape, reused by the rep home's routes (customer module, 2026-10-23).
export { toRepDealDto, toRepProductDto } from './controllers/rep-mappers';
export { SalesRepProductDto } from './dto/sales-rep.dto';
export {
  CUSTOMER_APP_LABEL,
  PHONE_AI_LABEL,
  HALL_MIN_LABEL,
  type MoveResult,
  type OrderInput,
  type OrderLineInput,
  type PickLineInput,
  SalesOrdersService,
} from './services/sales-orders.service';
// A warehouse's picking slips on its own printer (ADR-0410): the batch's sheet and the templates.
export {
  type BatchDetail,
  type BatchWarehouse,
  SalesBatchesService,
} from './services/sales-batches.service';
export { SalesDocumentTemplatesService } from './services/sales-document-templates.service';
export {
  type PipelineDetail,
  type PipelineInput,
  SalesPipelinesService,
  type StageInput,
} from './services/sales-pipelines.service';
export {
  APP_SETTINGS_MANAGE,
  type AppSettings,
  type AppSettingsInput,
  AppSettingsService,
  type Assortment,
} from './services/app-settings.service';
export {
  type ChannelDefault,
  type NumberFormat,
  ORDER_NUMBER_SCOPE,
  SalesSettingsService,
} from './services/sales-settings.service';
