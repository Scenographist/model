/** The witness interface. Give `assess` a scene and a question; read the claims separately. */
export { assess, type Question, type SpatialReport } from './report.ts';
export { NOT_ASSESSED, REPORT_SCHEMA, RouteError, SCENE_SCHEMA, type Answer, type Claim, type ClaimResult, type Footprint, type Portal, type RouteScene, type Solid, type Unknown, type UnknownCode, type Witness } from './contract.ts';
export { fromSpatialPlan, type SpatialPlan } from './spatial-plan.ts';
export type { Camera } from './framing.ts';
export type { Sight } from './visibility.ts';
export { score, type ClaimScore, type Judged } from './score.ts';
