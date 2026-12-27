import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog';
import { IdentityModule } from '../identity';
import { PosModule } from '../pos';
import { PricingModule } from '../pricing';
import { SalesModule } from '../sales';
import {
  PickPrintsController,
  PriceLabelsController,
  PrintBridgeController,
  PrintStationsController,
} from './controllers/printing.controller';
import { LabelFollowUpService } from './services/label-follow-up.service';
import { PickPrintsService } from './services/pick-prints.service';
import { PriceLabelsService } from './services/price-labels.service';
import { PrintJobsService } from './services/print-jobs.service';
import { PrintStationsService } from './services/print-stations.service';
import { TillPricesService } from './services/till-prices.service';
import { WarehousePrintersService } from './services/warehouse-printers.service';

/**
 * Price labels on 80 mm receipt printers (docs/modules/printing.md, ADR-0226): a till's prices
 * (pricing, catalog) for a staff member a till names (pos), drawn on the server and sent to the
 * phone, to a LAN printer or to a Windows PC's bridge; and the orders' picking slips on each
 * warehouse's own printer (sales, ADR-0410).
 */
@Module({
  imports: [IdentityModule, CatalogModule, PricingModule, PosModule, SalesModule],
  providers: [
    TillPricesService,
    PrintStationsService,
    PrintJobsService,
    PriceLabelsService,
    LabelFollowUpService,
    PickPrintsService,
    WarehousePrintersService,
  ],
  exports: [
    TillPricesService,
    PrintStationsService,
    PrintJobsService,
    PriceLabelsService,
    LabelFollowUpService,
    PickPrintsService,
    WarehousePrintersService,
  ],
})
export class PrintingModule {}

/** The HTTP side (api only). */
@Module({
  imports: [PrintingModule],
  controllers: [
    PriceLabelsController,
    PickPrintsController,
    PrintStationsController,
    PrintBridgeController,
  ],
})
export class PrintingHttpModule {}
