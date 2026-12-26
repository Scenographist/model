// Writes small STEP and IFC files from coordinates. It shares nothing with the readers under test.
import { OPENING_ID, SITE, WALL_ID } from '../../../src/production/cad/cases.ts';
type V = readonly [number, number, number];
const r = (x: number) => { const s = x.toFixed(9).replace(/0+$/, ''); return s === '-0.' ? '0.' : s; }, l = (v: readonly number[]) => `(${v.map(r).join(',')})`;

export class Step {
  private readonly rows: string[] = [];
  private readonly points = new Map<string, string>();
  private readonly edges = new Map<string, string>();
  private readonly unit: string;
  readonly context: string;
  constructor(prefix: 'MILLI' | null = 'MILLI') {
    this.unit = this.add(`(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(${prefix ? `.${prefix}.` : '$'},.METRE.))`);
    this.context = this.add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((${this.unit})) REPRESENTATION_CONTEXT('',''))`);
  }
  add(entity: string): string { this.rows.push(`#${this.rows.length + 1}=${entity};`); return `#${this.rows.length}`; }
  dir = (v: V) => this.add(`DIRECTION('',${l(v)})`);
  point = (v: V) => this.add(`CARTESIAN_POINT('',${l(v)})`);
  axis = (o: V, z: V, x: V) => this.add(`AXIS2_PLACEMENT_3D('',${this.point(o)},${this.dir(z)},${this.dir(x)})`);
  vertex(v: V): string { const k = l(v); if (!this.points.has(k)) this.points.set(k, this.add(`VERTEX_POINT('',${this.point(v)})`)); return this.points.get(k)!; }
  /** A line from a to b, stored once and turned as needed. */
  line(a: V, b: V): string {
    const back = this.edges.get(`${l(b)}${l(a)}`);
    if (back) return this.add(`ORIENTED_EDGE('',*,*,${back},.F.)`);
    const key = `${l(a)}${l(b)}`, d = b.map((x, i) => x - a[i]!) as unknown as V, n = Math.hypot(...d);
    if (!this.edges.has(key)) this.edges.set(key, this.add(`EDGE_CURVE('',${this.vertex(a)},${this.vertex(b)},${this.add(`LINE('',${this.point(a)},${this.add(`VECTOR('',${this.dir(d.map((x) => x / n) as unknown as V)},${r(n)})`)})`)},.T.)`));
    return this.add(`ORIENTED_EDGE('',*,*,${this.edges.get(key)!},.T.)`);
  }
  /** An arc turning about +z. `forward` false walks it the other way. */
  arc(c: V, R: number, a: V, b: V, forward: boolean): string {
    const key = `arc${l(a)}${l(b)}`;
    if (!this.edges.has(key)) this.edges.set(key, this.add(`EDGE_CURVE('',${this.vertex(a)},${this.vertex(b)},${this.add(`CIRCLE('',${this.axis(c, [0, 0, 1], [1, 0, 0])},${r(R)})`)},.T.)`));
    return this.add(`ORIENTED_EDGE('',*,*,${this.edges.get(key)!},${forward ? '.T.' : '.F.'})`);
  }
  face(surface: string, loops: string[][], same = true): string {
    const bounds = loops.map((e, i) => this.add(`${i ? 'FACE_BOUND' : 'FACE_OUTER_BOUND'}('',${this.add(`EDGE_LOOP('',(${e.join()}))`)},.T.)`));
    return this.add(`ADVANCED_FACE('',(${bounds.join()}),${surface},${same ? '.T.' : '.F.'})`);
  }
  plane = (o: V, n: V) => this.add(`PLANE('',${this.axis(o, n, Math.abs(n[0]) > 0.5 ? [0, 1, 0] : [1, 0, 0])})`);
  loop = (p: V[]) => p.map((a, i) => this.line(a, p[(i + 1) % p.length]!));
  /** A prism over an anticlockwise profile. `skip` leaves one side out. */
  prism(name: string, profile: readonly (readonly [number, number])[], h: number, skip = -1): string {
    const low = profile.map(([x, y]): V => [x, y, 0]), high = profile.map(([x, y]): V => [x, y, h]);
    const faces = [this.face(this.plane(high[0]!, [0, 0, 1]), [this.loop(high)]), this.face(this.plane(low[0]!, [0, 0, -1]), [this.loop([...low].reverse())])];
    low.forEach((a, i) => {
      const j = (i + 1) % low.length, b = low[j]!, n = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (i !== skip) faces.push(this.face(this.plane(a, [(b[1] - a[1]) / n, (a[0] - b[0]) / n, 0]), [this.loop([a, b, high[j]!, high[i]!])]));
    });
    return this.solid(name, faces);
  }
  solid = (name: string, faces: string[]) => this.add(`MANIFOLD_SOLID_BREP('${name}',${this.add(`CLOSED_SHELL('',(${faces.join()}))`)})`);
  /** A w × d plate with a round bore of radius R about (cx, cy). */
  bored(name: string, w: number, d: number, h: number, cx: number, cy: number, R: number): string {
    const at = (z: number, s: 1 | -1): V => [cx + s * R, cy, z], box = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]] as const;
    const low = box.map(([x, y]): V => [x, y, 0]), high = box.map(([x, y]): V => [x, y, h]), c = (z: number): V => [cx, cy, z];
    const hole = (z: number, up: boolean) => (up ? [this.arc(c(z), R, at(z, -1), at(z, 1), false), this.arc(c(z), R, at(z, 1), at(z, -1), false)] : [this.arc(c(z), R, at(z, 1), at(z, -1), true), this.arc(c(z), R, at(z, -1), at(z, 1), true)]);
    const faces = [this.face(this.plane(c(h), [0, 0, 1]), [this.loop(high), hole(h, true)]), this.face(this.plane(c(0), [0, 0, -1]), [this.loop([...low].reverse()), hole(0, false)])];
    low.forEach((a, i) => { const j = (i + 1) % 4, b = low[j]!, n = Math.hypot(b[0] - a[0], b[1] - a[1]); faces.push(this.face(this.plane(a, [(b[1] - a[1]) / n, (a[0] - b[0]) / n, 0]), [this.loop([a, b, high[j]!, high[i]!])])); });
    const wall = this.add(`CYLINDRICAL_SURFACE('',${this.axis(c(0), [0, 0, 1], [1, 0, 0])},${r(R)})`);
    // The bore faces inward, so its lower edge is walked against the axis.
    for (const s of [1, -1] as const) { const o = -s as 1 | -1; faces.push(this.face(wall, [[this.arc(c(0), R, at(0, s), at(0, o), false), this.line(at(0, s), at(h, s)), this.arc(c(h), R, at(h, s), at(h, o), true), this.line(at(h, o), at(0, o))]], false)); }
    return this.solid(name, faces);
  }
  product(id: string, name: string, items: string[]): { pd: string; rep: string } {
    const pd = this.add(`PRODUCT_DEFINITION('design','',${this.add(`PRODUCT_DEFINITION_FORMATION('','',${this.add(`PRODUCT('${id}','${name}','',())`)})`)},$)`);
    const rep = this.add(`SHAPE_REPRESENTATION('',(${items.join()}),${this.context})`);
    this.add(`SHAPE_DEFINITION_REPRESENTATION(${this.add(`PRODUCT_DEFINITION_SHAPE('','',${pd})`)},${rep})`);
    return { pd, rep };
  }
  use(id: string, name: string, parent: { pd: string; rep: string }, child: { pd: string; rep: string }, o: V, z: V, x: V): void {
    const nauo = this.add(`NEXT_ASSEMBLY_USAGE_OCCURRENCE('${id}','${name}','',${parent.pd},${child.pd},$)`);
    const t = this.add(`ITEM_DEFINED_TRANSFORMATION('','',${this.axis([0, 0, 0], [0, 0, 1], [1, 0, 0])},${this.axis(o, z, x)})`);
    const rel = this.add(`(REPRESENTATION_RELATIONSHIP('','',${child.rep},${parent.rep}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(${t}) SHAPE_REPRESENTATION_RELATIONSHIP())`);
    this.add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(${rel},${this.add(`PRODUCT_DEFINITION_SHAPE('','',${nauo})`)})`);
  }
  text = () => `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('part.step','2026-12-26T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n${this.rows.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
}

export interface WallOptions { unit?: 'm' | 'mm'; void?: boolean; wallGuid?: string; openingGuid?: string; wallClass?: string; site?: boolean; holes?: [x: number, z: number, w: number, h: number][] }
/** The 4 × 3 × 0.2 m wall with a 1 × 2 m window whose sill is 0.5 m up. */
export function wallIfc(o: WallOptions = {}): string {
  const k = o.unit === 'mm' ? 1000 : 1, rows: string[] = [], add = (e: string) => { rows.push(`#${rows.length + 1}=${e};`); return `#${rows.length}`; };
  const pt = (v: readonly number[]) => add(`IFCCARTESIANPOINT(${l(v)})`), world = add(`IFCAXIS2PLACEMENT3D(${pt([0, 0, 0])},$,$)`), up = add('IFCDIRECTION((0.,0.,1.))'), flat = add(`IFCAXIS2PLACEMENT2D(${pt([0, 0])},$)`);
  add(`IFCSIUNIT(*,.LENGTHUNIT.,${o.unit === 'mm' ? '.MILLI.' : '$'},.METRE.)`);
  if (o.site ?? true) {
    const t = (SITE.rotationDeg * Math.PI) / 180, crs = add(`IFCPROJECTEDCRS('${SITE.crs}',$,$,$,$,$,$)`);
    add(`IFCMAPCONVERSION(${world},${crs},${r(SITE.east)},${r(SITE.north)},${r(SITE.elevation)},${r(Math.cos(t))},${r(Math.sin(t))},${r(SITE.scale)})`);
  }
  const product = (type: string, guid: string, name: string, at: readonly number[], size: readonly number[], last: string) => {
    const place = add(`IFCLOCALPLACEMENT($,${add(`IFCAXIS2PLACEMENT3D(${pt(at.map((x) => x * k))},$,$)`)})`);
    const body = add(`IFCEXTRUDEDAREASOLID(${add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${flat},${r(size[0]! * k)},${r(size[1]! * k)})`)},$,${up},${r(size[2]! * k)})`);
    return add(`${type}('${guid}',$,'${name}',$,$,${place},${add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${add(`IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(${body}))`)}))`)},'t',${last})`);
  };
  const wall = product(o.wallClass ?? 'IFCWALL', o.wallGuid ?? WALL_ID, 'Wall', [0, 0, 0], [4, 0.2, 3], '.NOTDEFINED.');
  (o.holes ?? [[0, 0.5, 1, 2]]).forEach(([x, z, w, h], i) => {
    const hole = product('IFCOPENINGELEMENT', i ? `0OpenOpenOpenOpenOpen${i + 1}` : o.openingGuid ?? OPENING_ID, 'Window', [x, 0, z], [w, 0.2, h], '.OPENING.');
    if (o.void ?? true) add(`IFCRELVOIDSELEMENT('0VoidVoidVoidVoidVoid${i + 1}',$,$,$,${wall},${hole})`);
  });
  return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('wall.ifc','2026-12-26T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${rows.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
}
