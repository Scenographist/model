/**
 * Adapters for runs of external readers that the product has already recorded.
 * Nothing is run here. Each adapter accepts the versions whose records were
 * read when it was written, and refuses every other one until someone checks it.
 */
import { Refusal } from '../../core/refusal.ts';
import type { P3 } from '../../spatial/geometry/exact.ts';
import type { CadPart, CadRecord } from './contract.ts';

export const READERS = Object.freeze({
  IfcOpenShell: { versions: ['0.9.0.post1'], proves: 'file validity and a kernel tessellation; it is not a receiving application' },
  FreeCAD: { versions: ['1.1.3'], proves: 'headless import with default preferences; nothing about its window' },
  'cadquery-ocp STEPCAF/XDE': { versions: ['7.9.3.1.1'], proves: 'OCCT measurements of the imported solids; it is not a desktop application' },
} as const);
export type ReaderName = keyof typeof READERS;

function reader(name: string, version: unknown): CadRecord['reader'] {
  const known = READERS[name as ReaderName]?.versions as readonly string[] | undefined;
  if (!known) throw new Refusal('UNKNOWN_READER', `no adapter for ${name}`);
  if (typeof version !== 'string' || !known.includes(version)) throw new Refusal('UNSUPPORTED_VERSION', `${name} ${String(version)} has not been checked; known: ${known.join(', ')}`);
  return { name, version, mode: 'stored-record' };
}
const finite = (v: unknown, what: string): number => { if (typeof v !== 'number' || !Number.isFinite(v)) throw new Refusal('MALFORMED_RECORD', `${what} is not a number`); return v; };
const box = (min: readonly number[], max: readonly number[]): P3[] => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [0, 1, 2].map((a) => finite((i >> a) & 1 ? max[a] : min[a], 'a bound') / 1000) as unknown as P3);
const rest = { voids: [], parents: [], site: null, healing: null } as const;

/** docs/receiving/*-ifc-file-validity.json. The kernel's volume comes from triangles. Hidden objects are not in the file. */
export function fromIfcOpenShell(json: any): CadRecord {
  const [name, version] = String(json?.parser).split(' ');
  const parts = (json.objects as any[]).filter((o) => o.category !== 'omitted').map((o): CadPart => ({
    id: o.globalId, name: o.object, className: null,
    shape: { form: 'mesh', volumeM3: o.kernel === 'ok' ? finite(o.volume_m3, `${o.object} volume`) : null, defect: o.kernel === 'ok' ? null : String(o.kernel), corners: [], faces: { planar: finite(o.triangles, 'triangles'), curved: 0 } },
  }));
  return { ...rest, reader: reader(name!, version), inputSha256: json.fixture?.ifcSha256 ?? null, declaredUnit: 'm', parts, problems: json.schemaErrors ? [`${json.schemaErrors} schema errors`] : [] };
}
/** docs/receiving/*-step-freecad.json: one piece of one take. */
export function fromFreecadStep(json: any, take: string, piece: string): CadRecord {
  const row = (json?.pieces as any[] | undefined)?.find((p) => p.take === take && p.piece === piece);
  if (!row) throw new Refusal('MALFORMED_RECORD', `no ${piece} in take ${take}`);
  return {
    ...rest, reader: reader(json.receiver?.application, json.receiver?.version), inputSha256: null, declaredUnit: 'mm', problems: row.receiver === 'ok' ? [] : [String(row.receiver)],
    parts: (row.parts as any[]).map((p): CadPart => ({ id: '', name: p.label, className: null, shape: { form: 'exact-solid', volumeM3: finite(p.volumeMm3, `${p.label} volume`) * 1e-9, defect: null, corners: box(p.minMm, p.maxMm), faces: { planar: 6, curved: 0 } } })),
  };
}
/** scripts/intelligence/fixtures/int-09/native/readback.json: volumes and areas only, so no placement can be graded. */
export function fromOcpReadback(json: any): CadRecord {
  const f = json?.fixture;
  return {
    ...rest, reader: reader(json?.reader, json?.version), inputSha256: f.stepSha256, declaredUnit: 'mm', problems: f.valid === true ? [] : ['the reader called the file invalid'],
    parts: (f.solids as any[]).map((s): CadPart => ({ id: s.id, name: '', className: null, shape: { form: 'exact-solid', volumeM3: finite(s.volumeMm3, `${s.id} volume`) * 1e-9, defect: null, corners: [], faces: { planar: 0, curved: 0 } } })),
  };
}
