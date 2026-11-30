// Public API of the marketing module (docs/modules/marketing.md, ADR-0261). Nobody imports it but
// the composition root; named exports only (ESLint G2 rejects `export *`).
export { MarketingHttpModule, MarketingModule } from './marketing.module';
