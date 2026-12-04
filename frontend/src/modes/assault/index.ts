// Assault mode entry: setup, mode-owned sim modules, the director
// controller and the ended predicate the runtime uses to freeze the
// clock. Only app/ imports this (worker code imports ./runtime to stay
// isolated from src/content/meta.ts).
export { AssaultChannel, MatchSummaryChannel, assaultEnded, assaultModules } from './runtime';
export type { AssaultState } from './runtime';
export { defaultSetup } from './setup';
