// Public API of the hr module (docs/modules/hr.md, ADR-0131). Other modules import only this
// file; named exports only (ESLint G2 rejects `export *`). The composition roots mount its HTTP
// module; pos reads the card photos for the till's sign-in screen (HrSettingsService.photoUrlsOf).
export { HrHttpModule, HrModule } from './hr.module';
export {
  type AttendanceEvent,
  AttendanceService,
  type Dashboard,
  type DayRow,
  type MyAttendance,
  type PunchInput,
} from './services/attendance.service';
export {
  type CompanySchedule,
  type Employee,
  type EmployeeTerms,
  HrSettingsService,
  planFor,
  planSourceOf,
} from './services/hr-settings.service';
export {
  ATTENDANCE_MANAGE,
  ATTENDANCE_VIEW,
  type WorkSite,
  type WorkSiteInput,
  WorkSitesService,
} from './services/work-sites.service';
// Payroll (ADR-0235) reads the time report's days for the attendance KPI and the employees' cards.
export { HrReportsService, type ReportRow } from './services/reports.service';
export { type EmployeeRow, WorkforceService } from './services/workforce.service';
export {
  type PositionBaseSalary,
  type PositionSalarySchedule,
  PositionsService,
} from './services/positions.service';
