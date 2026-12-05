// Main-thread meta content barrel (ARCH-04): isolated from src/content/index.ts
// so sim-worker never transitively pulls campaign/scenario/meta-pack data.
export { loadMetaCatalog } from './meta-catalog';
export { composeBaseScenarioSetup } from './compose-setup';
export type {
  CampaignProjectDef,
  ContractKpiDef,
  ContractKpiMetric,
  FoundryNodeDef,
  MetaCatalog,
  ModifierPackDef,
  ScenarioDef,
} from './meta-schema';
