/** Puts the IFC and STEP readings of src/production/cad into the shape the receivers share. */
import { Z_UP_M, type Frame } from '../../spatial/geometry/frames.ts';
import type { CadRecord } from '../cad/contract.ts';
import { item, type Readback } from './contract.ts';

export function fromCad(r: CadRecord, format: 'ifc' | 'step', frame: Frame = Z_UP_M, build: string | null = null): Readback {
  const parent = new Map(r.parents.map((p) => [p.child, p.parent]));
  return {
    format, by: { name: r.reader.name, version: r.reader.version, build, options: 'defaults', plugins: {} }, frame, declaredUnit: r.declaredUnit, fps: null, files: [], openings: r.voids, problems: r.problems,
    // Only FreeCAD's stored run is a run of a receiving application. IfcOpenShell and OCP are parsers.
    evidence: r.reader.mode === 'stored-record' && r.reader.name === 'FreeCAD' ? 'application' : 'file',
    items: r.parts.map((p) => item({ id: p.id || null, name: p.name, className: p.className, parent: parent.get(p.id) ?? null, volumeM3: p.shape.volumeM3, corners: p.shape.corners.length ? p.shape.corners : null })),
  };
}
