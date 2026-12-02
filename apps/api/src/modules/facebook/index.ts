// Public API of the facebook module (docs/modules/facebook.md, ADR-0276). Nobody imports it but
// the composition root; named exports only (ESLint G2 rejects `export *`).
export { FacebookHttpModule, FacebookModule } from './facebook.module';
