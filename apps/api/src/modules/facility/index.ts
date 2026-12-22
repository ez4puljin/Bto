// Public API of the facility module (docs/modules/facility.md, ADR-0271). store-kpi reads the
// sellers' counter ratings (ADR-0392) and the equipment checks (ADR-0393), and the composition roots mount it; named exports only (ESLint G2 rejects `export *`).
export { FacilityHttpModule, FacilityModule, FacilityWorkerModule } from './facility.module';
export { type EquipmentWeek, EquipmentService } from './services/equipment.service';
export { type CounterDay, CounterFiguresService } from './services/counter-figures.service';
