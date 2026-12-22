// Public API of the store-kpi module (docs/modules/store-kpi.md, ADR-0386). Nobody imports it but
// the composition roots; named exports only (ESLint G2 rejects `export *`).
export { StoreKpiHttpModule, StoreKpiModule } from './store-kpi.module';
