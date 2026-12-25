/** Seven profiles. Versions and losses follow the product's docs/receiving-tools.md at the pin. */
import { SCENE, Z_UP_M, Z_UP_MM, type Frame } from '../../spatial/geometry/frames.ts';
import { FIELDS, type Field, type Format, type Profile, type ReceiverPin, type Rule } from './contract.ts';

/** The product's native STEP axes, (x, y, z) → (x, z, y). This swaps two axes, so it mirrors. */
export const STEP_NATIVE_MM: Frame = { name: 'step-native-mm', unit: 'mm', axes: [[1, 0, 0], [0, 0, 1], [0, 1, 0]] };

const BPY = '6dba84d904e6';
const blender = (version: string, build: string | null): ReceiverPin => ({ name: 'Blender', version, build, frame: Z_UP_M, plugins: {} });
const dmx: ReceiverPin = { name: 'BlenderDMX', version: '2.3.2', build: '0928495a92a33ff1c4c2a4036d90f0c84669d3e8', frame: Z_UP_M, plugins: { Blender: `5.3.1+${BPY}` } };

const fields = (required: string, optional = '', lossy = ''): Record<Field, Rule> => {
  const has = (s: string, f: string) => s.split(' ').includes(f);
  return Object.fromEntries(FIELDS.map((f) => [f, has(required, f) ? 'required' : has(optional, f) ? 'optional' : has(lossy, f) ? 'lossy' : 'unsupported'])) as Record<Field, Rule>;
};
const tolerance = { lengthM: 0.001, angleDeg: 0.1 };

export const PROFILES: Readonly<Record<Format, Profile>> = {
  glb: {
    format: 'glb', fileFrame: SCENE, tolerance, receivers: [blender('4.0.2', null), blender('5.3.1', BPY), { name: 'Godot', version: '4.7.2', build: null, frame: SCENE, plugins: {} }],
    fields: fields('identity units placement dimensions materials textures files', 'hierarchy lights camera animation timing', 'names'),
    uses: { 'engine-scene': ['identity', 'units', 'placement', 'dimensions', 'materials', 'textures', 'files'], 'engine-collision': ['identity', 'units', 'placement', 'dimensions'], 'animated-scene': ['identity', 'units', 'placement', 'animation'] },
  },
  usd: {
    format: 'usd', fileFrame: SCENE, tolerance, receivers: [blender('5.3.1', BPY)],
    fields: fields('identity units placement dimensions camera files', 'hierarchy lights animation timing textures', 'names materials'),
    uses: { previs: ['identity', 'units', 'placement', 'dimensions', 'camera', 'files'], 'timed-previs': ['identity', 'units', 'placement', 'camera', 'animation', 'timing', 'files'], 'look-review': ['identity', 'placement', 'materials', 'textures'] },
  },
  ifc: {
    format: 'ifc', fileFrame: Z_UP_M, tolerance, receivers: [],
    fields: fields('identity names units placement dimensions classes openings', 'hierarchy materials'),
    uses: { coordination: ['identity', 'units', 'placement', 'dimensions', 'classes', 'openings'], massing: ['units', 'placement', 'dimensions'] },
  },
  step: {
    format: 'step', fileFrame: Z_UP_MM, tolerance, receivers: [{ name: 'FreeCAD', version: '1.1.3', build: 'OCCT 7.9.3', frame: Z_UP_M, plugins: {} }],
    fields: fields('units placement dimensions', 'identity hierarchy', 'names'),
    uses: { 'build-sheet': ['units', 'placement', 'dimensions'], 'named-assembly': ['identity', 'names', 'hierarchy', 'units', 'placement', 'dimensions'] },
  },
  dxf: {
    format: 'dxf', fileFrame: Z_UP_M, tolerance, receivers: [blender('4.0.2', null)],
    fields: fields('units placement dimensions layers', '', 'identity names'),
    uses: { 'layout-reference': ['units', 'placement', 'dimensions', 'layers'], 'object-exchange': ['identity', 'units', 'placement', 'dimensions'] },
  },
  mvr: {
    format: 'mvr', fileFrame: Z_UP_MM, tolerance, receivers: [dmx],
    fields: fields('identity names hierarchy units placement focus patch files', '', 'lights'),
    uses: { 'lighting-rig': ['identity', 'units', 'placement', 'focus', 'patch', 'files'], 'patch-sheet': ['identity', 'patch'] },
  },
  gdtf: {
    format: 'gdtf', fileFrame: Z_UP_MM, tolerance, receivers: [dmx],
    fields: fields('identity names definition', 'lights'),
    uses: { 'fixture-definition': ['definition'] },
  },
};
/** Applications that were never run. IFC has no pinned receiving application: IfcOpenShell is a parser. */
export const UNAVAILABLE = Object.freeze(['Bonsai', 'Revit', 'Archicad', 'AutoCAD', 'LibreCAD', 'Unreal', 'Vectorworks', 'grandMA3']);
