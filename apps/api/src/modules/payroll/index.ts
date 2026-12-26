// Public API of the payroll module (docs/modules/payroll.md, ADR-0235). Other modules import only
// this file; named exports only. The composition root mounts its HTTP module; only store-kpi imports it (ADR-0386).
export { PayrollHttpModule, PayrollModule } from './payroll.module';
export {
  KPI_MEASURES,
  type KpiMeasured,
  type KpiMeasureRequest,
  type KpiMeasures,
  type PayrollTurnDays,
  type TurnHandoverCount,
} from './kpi-measures';
export { PAYROLL_MANAGE, PAYROLL_SCORE, PAYROLL_VIEW } from './payroll.rights';
// The store's sales plans (`store-kpi`, ADR-0386) ask whether a month is approved and pass on a change.
export { PayrollRunsService } from './services/payroll-runs.service';
// Whose KPI a decision on stock takes from (ADR-0395).
export { PayrollPositionKpisService } from './services/payroll-position-kpis.service';
export { PayrollSettingsService } from './services/payroll-settings.service';
export { PayrollTermsService } from './services/payroll-terms.service';
export {
  PayrollSourceDeductionsService,
  type PayrollSourceDeductionInput,
  type PayrollSourceDeductionView,
  type PayrollSourceKind,
} from './services/payroll-source-deductions.service';
