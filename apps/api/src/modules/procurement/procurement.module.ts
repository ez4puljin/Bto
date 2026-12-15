import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog';
import { ErkhetPricesModule } from '../erkhet';
import { IdentityModule } from '../identity';
import { InventoryModule, RECEIPT_PROGRESS } from '../inventory';
import { PartnersModule } from '../partners';
import {
  PurchaseOrdersController,
  SupplierOrderersController,
  TrucksController,
} from './controllers/purchase-orders.controller';
import { PurchasePlansController } from './controllers/purchase-plans.controller';
import { ReorderControlController } from './controllers/reorder-control.controller';
import { InvoiceCheckFlowService } from './services/invoice-check-flow.service';
import { OrderHistoryService } from './services/order-history.service';
import { OrderLastPricesService } from './services/order-last-prices.service';
import { OrderLoadsService } from './services/order-loads.service';
import { OrderProgressService } from './services/order-progress.service';
import { PurchaseOrderGridService } from './services/purchase-order-grid.service';
import { PurchaseOrdersService } from './services/purchase-orders.service';
import { PurchasePlansService } from './services/purchase-plans.service';
import { ReorderAlertsService } from './services/reorder-alerts.service';
import { ReorderBulkService } from './services/reorder-bulk.service';
import { ReorderControlService } from './services/reorder-control.service';
import { ReorderDecisionsService } from './services/reorder-decisions.service';
import { SupplierLeadTimesService } from './services/supplier-lead-times.service';
import { SupplierOrderersService } from './services/supplier-orderers.service';

/**
 * Purchase orders by supplier (ADR-0115, docs/modules/procurement.md). It binds inventory's
 * RECEIPT_PROGRESS, so a supplier follows its receipt from the keepers' confirmation to the
 * accountant's price check without inventory importing this module.
 */
@Module({
  // ADR-0365: Erkhet's last receipt prices for the order window's «Сүүлийн үнэ» (read only).
  imports: [IdentityModule, CatalogModule, PartnersModule, InventoryModule, ErkhetPricesModule],
  providers: [
    PurchaseOrdersService,
    PurchaseOrderGridService,
    SupplierOrderersService,
    OrderProgressService,
    OrderHistoryService,
    OrderLoadsService,
    OrderLastPricesService,
    InvoiceCheckFlowService,
    ReorderControlService,
    ReorderDecisionsService,
    ReorderAlertsService,
    ReorderBulkService,
    SupplierLeadTimesService,
    PurchasePlansService,
    { provide: RECEIPT_PROGRESS, useExisting: OrderProgressService },
  ],
  exports: [
    PurchaseOrdersService,
    PurchaseOrderGridService,
    SupplierOrderersService,
    OrderHistoryService,
    OrderLoadsService,
    InvoiceCheckFlowService,
    ReorderControlService,
    ReorderDecisionsService,
    ReorderAlertsService,
    ReorderBulkService,
    SupplierLeadTimesService,
    PurchasePlansService,
    RECEIPT_PROGRESS,
  ],
})
export class ProcurementModule {}

/** The HTTP side of procurement (api only). */
@Module({
  imports: [ProcurementModule],
  controllers: [
    PurchaseOrdersController,
    SupplierOrderersController,
    TrucksController,
    ReorderControlController,
    PurchasePlansController,
  ],
})
export class ProcurementHttpModule {}
