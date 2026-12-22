import { Module } from '@nestjs/common';
import { HrModule } from '../hr';
import { IdentityModule } from '../identity';
import { KPI_MEASURES, PayrollModule } from '../payroll';
import { PosModule } from '../pos';
import { SalesPlansController } from './controllers/sales-plans.controller';
import { SalesPlansService } from './services/sales-plans.service';
import { StoreKpiMeasuresService } from './services/store-kpi-measures.service';

/**
 * The supermarket's sales plans and the KPI measures read from its tills (docs/modules/store-kpi.md,
 * ADR-0386). It reads pos and hr, and binds payroll's `KPI_MEASURES`; nobody imports it.
 */
@Module({
  imports: [IdentityModule, HrModule, PosModule, PayrollModule],
  providers: [
    SalesPlansService,
    StoreKpiMeasuresService,
    { provide: KPI_MEASURES, useExisting: StoreKpiMeasuresService },
  ],
  exports: [SalesPlansService, StoreKpiMeasuresService, KPI_MEASURES],
})
export class StoreKpiModule {}

/** The HTTP side (api only). */
@Module({
  imports: [StoreKpiModule],
  controllers: [SalesPlansController],
})
export class StoreKpiHttpModule {}
