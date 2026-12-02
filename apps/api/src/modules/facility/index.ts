// Public API of the facility module (docs/modules/facility.md, ADR-0271). Nobody imports it but
// the composition roots; named exports only (ESLint G2 rejects `export *`).
export { FacilityHttpModule, FacilityModule, FacilityWorkerModule } from './facility.module';
