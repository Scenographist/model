/** Reads BlenderDMX runs that the product stored. Other versions are refused until someone has checked their records. */
import { Refusal } from '../../core/refusal.ts';
import { PROFILES } from './profiles.ts';

export interface DmxRow { readonly rig: string; readonly object: string; readonly positionM: number; readonly orientationDeg: number; readonly aimed: boolean }
/** docs/receiving/*-blenderdmx-measurement.json: how far each fixture landed from where its file put it. */
export function dmxMeasurement(json: any): DmxRow[] {
  const pin = PROFILES.mvr.receivers[0]!, r = json?.receiver;
  if (r?.tool !== pin.name || r.toolVersion !== pin.version || `${r.blender}+${r.blenderBuildHash}` !== pin.plugins['Blender']) throw new Refusal('UNSUPPORTED_VERSION', `${r?.tool} ${r?.toolVersion} on ${r?.blender} is not the pinned receiver`);
  return Object.entries(json.rigs as Record<string, any[]>).flatMap(([rig, rows]) => rows.map((o) => {
    if (![o.position?.fileToReturn, o.orientation?.fileToReturn].every(Number.isFinite)) throw new Refusal('MALFORMED_RECORD', `${rig} ${o.object} has no measurement`);
    return { rig, object: o.object, positionM: o.position.fileToReturn, orientationDeg: o.orientation.fileToReturn, aimed: o.aimConstraint === true };
  }));
}
