import { Module } from '@nestjs/common';
import { FacilityModule } from '../facility';
import { HrModule } from '../hr';
import { IdentityModule } from '../identity';
import { InventoryModule } from '../inventory';
import { KPI_MEASURES, PayrollModule } from '../payroll';
import { PosModule } from '../pos';
import { SalesPlansController } from './controllers/sales-plans.controller';
import {
  OverstockController,
  StockDecisionsController,
} from './controllers/stock-decisions.controller';
import { RecordMeasuresService } from './services/record-measures.service';
import { SalesProgressController } from './controllers/sales-progress.controller';
import { SalesPlansService } from './services/sales-plans.service';
import { SalesProgressService } from './services/sales-progress.service';
import { StockDecisionsService } from './services/stock-decisions.service';
import { StoreKpiMeasuresService } from './services/store-kpi-measures.service';

/**
 * The supermarket's sales plans and the KPI measures read from its records (docs/modules/store-kpi.md,
 * ADR-0386, ADR-0392). It reads pos, inventory, facility and hr, and binds payroll's `KPI_MEASURES`;
 * nobody imports it.
 */
@Module({
  imports: [IdentityModule, HrModule, PosModule, PayrollModule, InventoryModule, FacilityModule],
  providers: [
    SalesPlansService,
    RecordMeasuresService,
    SalesProgressService,
    StockDecisionsService,
    StoreKpiMeasuresService,
    { provide: KPI_MEASURES, useExisting: StoreKpiMeasuresService },
  ],
  exports: [
    SalesPlansService,
    SalesProgressService,
    StockDecisionsService,
    StoreKpiMeasuresService,
    KPI_MEASURES,
  ],
})
export class StoreKpiModule {}

/** The HTTP side (api only). */
@Module({
  imports: [StoreKpiModule, PosModule],
  controllers: [
    SalesPlansController,
    SalesProgressController,
    StockDecisionsController,
    OverstockController,
  ],
})
export class StoreKpiHttpModule {}
