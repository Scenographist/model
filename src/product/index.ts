export { canonical, compare, deepFreeze, digestOf, sha256 } from "./canonical.ts";
export { compareInventories, explainFreshness, type Compatibility, type Drift, type Freshness, type InterfaceChange, type SourceClaim, type StaleReason } from "./drift.ts";
export { parseBindings, readDeployment, type Binding, type Workflow } from "./deployment.ts";
export { Refusal } from "./errors.ts";
export { GitObjectReader, runGit, type TreeEntry } from "./git-objects.ts";
export { buildInventory, checkInventory, classify, productGraph, resolveLocal, serializeInventory, summarize, type Coverage, type FileRecord, type GraphModule, type Inventory, type RepoGraph, type TestRecord, type TraceStep } from "./inventory.ts";
export { EVIDENCE_PACKAGES, GRAPH_PACKAGES, productModules, SCENE_PACKAGES, type ProductModules } from "./loader.ts";
export { LOCK_CONTRACT, LOCKED_INTERFACES, openProduct, parseLock, proposeLock, readLock, type ProductLock } from "./lock.ts";
export { languageOf, type Declaration, type Language, type RouteFact } from "./source.ts";
