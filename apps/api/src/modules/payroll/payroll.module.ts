import { Module } from '@nestjs/common';
import { HrModule } from '../hr';
import { IdentityModule } from '../identity';
import { KpiRatingsController } from './controllers/kpi-ratings.controller';
import { PayrollController } from './controllers/payroll.controller';
import { PayrollAdvancesService } from './services/payroll-advances.service';
import { PayrollExportsService } from './services/payroll-exports.service';
import { PayrollKpiRatingsService } from './services/payroll-kpi-ratings.service';
import { PayrollKpiScoresService } from './services/payroll-kpi-scores.service';
import { PayrollMyKpiService } from './services/payroll-my-kpi.service';
import { PayrollPeopleService } from './services/payroll-people.service';
import { PayrollPositionKpisService } from './services/payroll-position-kpis.service';
import { PayrollRunsService } from './services/payroll-runs.service';
import { PayrollSalariesService } from './services/payroll-salaries.service';
import { PayrollSettingsService } from './services/payroll-settings.service';
import { PayrollTermsService } from './services/payroll-terms.service';
import { PayrollSourceDeductionsService } from './services/payroll-source-deductions.service';
import { PayrollTurnsService } from './services/payroll-turns.service';

/**
 * Payroll with KPI evaluation (docs/modules/payroll.md, ADR-0235): the rates, KPI templates, each
 * employee's pay terms, advances and the monthly runs. Depends on identity and hr (the staff list
 * and the time report's days); store-kpi alone imports it, to bind the tills' measures (ADR-0386).
 */
@Module({
  imports: [IdentityModule, HrModule],
  providers: [
    PayrollPeopleService,
    PayrollSettingsService,
    PayrollTermsService,
    PayrollPositionKpisService,
    PayrollKpiRatingsService,
    PayrollKpiScoresService,
    PayrollRunsService,
    PayrollTurnsService,
    PayrollMyKpiService,
    PayrollSalariesService,
    PayrollAdvancesService,
    PayrollSourceDeductionsService,
  ],
  exports: [
    PayrollSettingsService,
    PayrollTermsService,
    PayrollSalariesService,
    PayrollPositionKpisService,
    PayrollKpiRatingsService,
    PayrollRunsService,
    PayrollTurnsService,
    PayrollMyKpiService,
    PayrollAdvancesService,
    PayrollSourceDeductionsService,
  ],
})
export class PayrollModule {}

/** The HTTP side of payroll (api only). */
@Module({
  imports: [PayrollModule, IdentityModule],
  controllers: [KpiRatingsController, PayrollController],
  providers: [PayrollExportsService],
})
export class PayrollHttpModule {}
