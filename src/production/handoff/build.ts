/** Builds a dossier from the experience graph (#20), as one reader may see it, and from checks run here. */
import { digestJson } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import type { SceneContract } from '../../scene/contract/index.ts';
import type { Entity, ExperienceGraph } from '../../scene/graph/index.ts';
import { openView } from '../../scene/query/view.ts';
import type { ReadAuthority } from '../../scene/query/types.ts';
import { obbCorners, obbSeparation, type Obb } from '../../spatial/geometry/bounds.ts';
import { rotationXYZ } from '../../spatial/geometry/frames.ts';
import { PROFILES } from '../receivers/profiles.ts';
import type { Field } from '../receivers/contract.ts';
import { HANDOFF_SCHEMA, type AssetRow, type Check, type CueRow, type Dossier, type Finding, type HandoffInput, type HumanCheck, type InteropRow, type InventoryRow, type LightRow, type Size, type Vec } from './contract.ts';

/** Closer than this, two boxes stand against each other. */
export const CONTACT_M = 0.001;
export const MAX_OBJECTS = 5_000;
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const tidy = (n: number) => Number(n.toFixed(6)) + 0;

/** Lights and cameras are objects, and media are files. */
const TARGETS: Readonly<Record<string, string>> = { light: 'object', camera: 'object', media: 'asset' };
interface Params { mode: string; universe: number; address: number }
interface Snapshot { objects: { id: string; kind: string; params: unknown }[]; settings: Record<string, unknown> }
interface Score { cues: { id: string; changes: { trackId: string; points: { at: number }[] }[] }[] }

/** `scene` is the document the graph was made from: a live scene or a take's snapshot. */
export function buildHandoff(contract: SceneContract, graph: ExperienceGraph, scene: unknown, authority: ReadAuthority, input: HandoffInput): Dossier {
  if (!input.purpose.trim() || !input.formats.length) throw new Refusal('MALFORMED_HANDOFF', 'a purpose and at least one format are needed');
  const view = openView(graph, input.principal, authority), all = [...view.entities.values()], of = (kind: string) => all.filter((e) => e.kind === kind).sort((a, b) => byText(a.nativeKey, b.nativeKey));
  if (!of('scene').length) throw new Refusal('unknown-revision', 'no such scene that you can read');
  const read = contract.readScene(scene);
  if (!read.ok || contract.digest(read.value) !== graph.sceneDigest) throw new Refusal('stale-source', 'the scene is not the one the graph was made from');
  const snapshot = read.value as unknown as Snapshot, key = (ref: string) => view.entities.get(ref)?.nativeKey ?? null, objects = of('object'), findings: Finding[] = [];
  if (objects.length > MAX_OBJECTS) throw new Refusal('TOO_LARGE', `${objects.length} objects; at most ${MAX_OBJECTS}`);
  const find = (code: Finding['code'], ids: readonly string[], detail: string) => { findings.push({ code, ids: [...ids], detail }); };
  const shape = (o: Entity) => view.one('geometry', o.nativeKey)!.properties as { position: Vec; size: Size; rotation: Vec; asset: string | null; kind: string; representation: string };
  const up = (o: Entity, kind: string) => { const e = view.from(o.ref, kind)[0]; return e ? key(e.to) : null; };

  // ---- inventory and geometry
  const rows = objects.map((o): InventoryRow => {
    const g = shape(o), m = up(o, 'assigned');
    if (m !== null && view.one('material', m)!.properties['color'] === undefined) find('material-undefined', [o.nativeKey, m], `the scene does not define the material ${m}`);
    return { id: o.nativeKey, name: o.label, kind: g.kind, parent: up(o, 'child-of'), mountedOn: up(o, 'mounted-on'), positionM: g.position, sizeM: g.size, rotationDeg: g.rotation, material: m, fidelity: `${g.representation}, ${String(o.properties['provenance'])}` };
  });
  const byId = new Map(rows.map((r) => [r.id, r])), bounds = of('scene')[0]!.properties['bounds'] as Size;
  const boxes = rows.map((r) => {
    const box: Obb = { centre: [r.positionM.x, r.positionM.y, r.positionM.z], half: [r.sizeM.width / 2, r.sizeM.height / 2, r.sizeM.depth / 2], rotation: rotationXYZ([r.rotationDeg.x, r.rotationDeg.y, r.rotationDeg.z]) };
    const c = obbCorners(box), span = [0, 1, 2].map((k) => [Math.min(...c.map((p) => p[k]!)), Math.max(...c.map((p) => p[k]!))] as const), [x, y, z] = span as [readonly [number, number], readonly [number, number], readonly [number, number]];
    if (y[0] < -CONTACT_M) find('below-floor', [r.id], `reaches ${tidy(-y[0])} m below the floor`);
    const over = Math.max(-x[0] - bounds.width / 2, x[1] - bounds.width / 2, -z[0] - bounds.depth / 2, z[1] - bounds.depth / 2, y[1] - bounds.height);
    if (over > CONTACT_M) find('outside-bounds', [r.id], `reaches ${tidy(over)} m past the scene's stated ${bounds.width} × ${bounds.depth} × ${bounds.height} m`);
    return { r, box, x, y, z };
  }).filter(({ r }) => r.kind !== 'opening').sort((a, b) => a.x[0] - b.x[0] || byText(a.r.id, b.r.id));
  const joined = (a: InventoryRow, b: InventoryRow) => a.parent === b.id || b.parent === a.id || a.mountedOn === b.id || b.mountedOn === a.id;
  let pairs = 0;
  const near = <T extends readonly [number, number]>(a: T, b: T) => a[0] < b[1] && b[0] < a[1];
  boxes.forEach((a, i) => {
    for (let j = i + 1; j < boxes.length && boxes[j]!.x[0] < a.x[1]; j++) {
      const b = boxes[j]!;
      if (!near(a.y, b.y) || !near(a.z, b.z) || joined(a.r, b.r)) continue;
      pairs++;
      const { gap } = obbSeparation(a.box, b.box);
      if (gap < -CONTACT_M) find('overlap', [a.r.id, b.r.id].sort(byText), `the boxes share space, ${tidy(-gap)} m deep`);
    }
  });
  for (const r of rows) if (r.kind === 'opening' && r.parent === null) find('opening-without-host', [r.id], 'no wall is named for this opening');
  const rules = of('evaluation');
  for (const e of rules) { const p = e.properties as { outcome: string; required: number; actual: number | null }; if (p.outcome !== 'satisfied') find(p.outcome === 'violated' ? 'rule-broken' : 'rule-unknown', [e.nativeKey], p.outcome === 'violated' ? `${tidy(p.actual!)} m where ${p.required} m is asked for` : 'the rule could not be checked'); }

  // ---- assets
  const used = new Map<string, string[]>(), add = (file: string, id: string) => used.set(file, [...(used.get(file) ?? []), id]);
  for (const o of objects) { const a = shape(o).asset; if (a !== null) add(a, o.nativeKey); }
  for (const t of of('track')) { const target = t.properties['target'] as { kind: string; id: string }; if (target.kind === 'media') add(target.id, t.nativeKey); }
  const assets = [...used].sort(([a], [b]) => byText(a, b)).map(([file, usedBy]): AssetRow => {
    const f = Object.hasOwn(input.assets ?? {}, file) ? input.assets![file]! : null, rights = f?.rights ? (f.rights.allowed ? 'allowed' : 'refused') : 'unknown';
    if (rights === 'refused') find('asset-not-allowed', usedBy, `${file}: ${f!.rights!.reasons.join('; ') || 'refused'}`);
    return { file, usedBy: usedBy.sort(byText), sha256: f?.sha256 ?? null, rights, reasons: f?.rights?.reasons ?? [] };
  });

  // ---- lighting. The patch is read from the snapshot, for lights this reader may see.
  const params = new Map(snapshot.objects.map((o) => [o.id, o.params as Params])), patched = new Map<string, string[]>();
  const lighting = of('light').map((l): LightRow => {
    const p = l.properties as { type: string; colour: string; beamAngle: number; focus: Vec }, r = byId.get(l.nativeKey)!, d = params.get(l.nativeKey)!, at = `${d.universe}.${d.address}`;
    patched.set(at, [...(patched.get(at) ?? []), l.nativeKey]);
    return { id: l.nativeKey, name: l.label, type: p.type, colour: p.colour, beamDeg: p.beamAngle, mountedOn: r.mountedOn, focusM: p.focus, throwM: tidy(Math.hypot(p.focus.x - r.positionM.x, p.focus.y - r.positionM.y, p.focus.z - r.positionM.z)), mode: d.mode, universe: d.universe, address: d.address };
  });
  for (const [at, ids] of patched) if (ids.length > 1) find('patch-collision', ids, `all start at address ${at}`);

  // ---- cues
  const clock = of('score')[0], tps = (clock?.properties['ticksPerSecond'] as number | undefined) ?? 1, end = (clock?.properties['durationTicks'] as number | undefined) ?? 0;
  const stored = new Map(((snapshot.settings['playback-score'] as Score | undefined)?.cues ?? []).map((c) => [c.id, c])), seconds = (n: number) => tidy(n / tps);
  const lasts = (cue: string, track: string) => Math.max(0, ...(stored.get(cue)?.changes.filter((c) => c.trackId === track).flatMap((c) => c.points.map((p) => p.at)) ?? []));
  const timed: { id: string; order: number; at: number; tracks: string[] }[] = [];
  const cues = of('cue').map((c) => {
    const t = c.properties['trigger'] as { type: string; at?: number }, tracks = view.from(c.ref, 'changes').map((e) => view.entities.get(e.to)!).sort((a, b) => byText(a.nativeKey, b.nativeKey));
    if (t.type === 'time') timed.push({ id: c.nativeKey, order: c.properties['order'] as number, at: t.at!, tracks: tracks.map((x) => x.nativeKey) });
    const row: CueRow = { id: c.nativeKey, name: c.label, trigger: t.type, seconds: t.type === 'time' ? seconds(t.at!) : null, changes: tracks.map((x) => { const target = x.properties['target'] as { kind: string; id: string }; return { param: String(x.properties['param']), target: view.mayName(TARGETS[target.kind] ?? target.kind, target.id) ? `${target.kind} ${target.id}` : target.kind, overSeconds: seconds(lasts(c.nativeKey, x.nativeKey)) }; }) };
    return { row, order: c.properties['order'] as number };
  }).sort((a, b) => (a.row.seconds ?? Infinity) - (b.row.seconds ?? Infinity) || a.order - b.order || byText(a.row.id, b.row.id)).map((x) => x.row);
  timed.sort((a, b) => a.at - b.at || a.order - b.order || byText(a.id, b.id));
  const busy = new Map<string, { id: string; until: number }>();
  for (const c of timed) for (const track of c.tracks) {
    const until = c.at + lasts(c.id, track), before = busy.get(track);
    if (before && before.until > c.at) find('cue-takes-over', [before.id, c.id], `${c.id} takes ${track} over at ${seconds(c.at)} s, before ${before.id} is done at ${seconds(before.until)} s`);
    if (until > end) find('cue-past-end', [c.id], `${track} still changes at ${seconds(until)} s; the score ends at ${seconds(end)} s`);
    busy.set(track, { id: c.id, until });
  }
  // A link to something that does not exist is not in the view, so these come from the graph. What exists but is hidden stays unsaid.
  const known = new Set(graph.entities.map((e) => e.ref));
  for (const e of graph.edges) if (['targets', 'at-stop', 'triggered-by-entry'].includes(e.kind) && !known.has(e.to) && key(e.from) !== null) {
    const [kind, id] = e.to.slice(e.to.indexOf('#') + 1).split(':') as [string, string];
    find('dangling', [key(e.from)!], view.mayName(kind, decodeURIComponent(id)) ? `${kind} ${decodeURIComponent(id)} is not in this revision` : 'names something that is not in this revision');
  }

  // ---- what each format cannot carry of this scene
  const holds: readonly (readonly [Field, boolean, string])[] = [
    ['hierarchy', rows.some((r) => r.parent !== null), 'parents'], ['materials', rows.some((r) => r.material !== null), 'materials'], ['lights', lighting.length > 0, 'lights'], ['focus', lighting.length > 0, 'light focus'], ['patch', lighting.length > 0, 'DMX patch'],
    ['camera', rows.some((r) => r.kind === 'camera'), 'cameras'], ['openings', rows.some((r) => r.kind === 'opening'), 'wall openings'], ['timing', cues.length > 0, 'cues and timing'], ['names', rows.length > 0, 'names'], ['identity', rows.length > 0, 'object ids'], ['dimensions', rows.length > 0, 'sizes'],
  ];
  const interoperability = [...new Set(input.formats)].sort(byText).map((format): InteropRow => {
    const p = PROFILES[format], here = (input.reports ?? []).filter((r) => r.format === format), given = here.find((r) => r.sceneDigest === graph.sceneDigest)?.report, has = (rule: string) => holds.filter(([f, present]) => present && p.fields[f] === rule).map(([, , text]) => text);
    return {
      format, notCarried: has('unsupported'), mayChange: has('lossy'), receivers: p.receivers.map((r) => `${r.name} ${r.version}`), application: given?.stages.semantics.state ?? 'NOT_RUN',
      why: given ? given.stages.semantics.why : here.length ? 'the report is about another revision' : 'nobody opened such a file of this revision in an application', losses: given ? [...given.losses.mandatory, ...given.losses.other] : [], unread: given?.unread ?? [],
    };
  });

  // ---- what stays open
  const ids = (test: (r: InventoryRow) => boolean) => rows.filter(test).map((r) => r.id), equipment = of('equipment'), inFile = ids((r) => r.fidelity.startsWith('asset'));
  const humanChecks: HumanCheck[] = [
    { role: 'structural or rigging engineer', question: 'Can the structure and every hanging point carry the load? Weights are not stored.', ids: ids((r) => r.mountedOn !== null || r.kind === 'lighting_position') },
    { role: 'electrician', question: `Are supplies, circuits and protection right? ${equipment.filter((e) => e.properties['ratedWatts'] === null).length} of ${equipment.length} listed devices have no rated power.`, ids: equipment.map((e) => e.nativeKey) },
    { role: 'fire and access officer', question: 'Are escape routes, widths, access and occupancy acceptable under the rules of this place? No code was applied.', ids: ids((r) => r.kind === 'opening') },
    { role: 'lighting designer', question: 'Are levels, spill and glare acceptable? Light output is not stored.', ids: lighting.map((l) => l.id) },
    { role: 'site surveyor', question: 'Does the building match the drawing? Nothing here was measured on site.', ids: [] },
    { role: 'fabricator', question: 'Do the supplied models fit their boxes? The files were not opened.', ids: inFile },
    { role: 'show operator', question: 'Do the cues work on the real equipment? They were only listed.', ids: cues.map((c) => c.id) },
    { role: 'rights manager', question: 'May each file be used for this purpose?', ids: assets.filter((a) => a.rights !== 'allowed').map((a) => a.file) },
    { role: 'receiving application user', question: 'Does each file open correctly in the exact version that will be used?', ids: interoperability.filter((i) => i.application !== 'PASS').map((i) => i.format) },
  ].map((h) => ({ ...h, state: 'open' as const }));
  const count = (...codes: Finding['code'][]) => findings.filter((f) => codes.includes(f.code)).length;
  const checks: Check[] = [
    { name: 'boxes that share space', method: 'separating axes on oriented boxes', covered: pairs, findings: count('overlap'), limits: 'boxes, not meshes; a parent with its child, a mount with what hangs on it, and openings are left out' },
    { name: 'inside the stated bounds and above the floor', method: 'corners of each box', covered: rows.length, findings: count('outside-bounds', 'below-floor'), limits: 'bounds as centred on the origin' },
    { name: 'authored requirements', method: "the product's assessAuthoringRules", covered: rules.length, findings: count('rule-broken', 'rule-unknown'), limits: 'two kinds of rule; no building code' },
    { name: 'lights that start at one address', method: 'universe and address compared', covered: lighting.length, findings: count('patch-collision'), limits: 'how many channels a mode uses is not in the scene, so partial overlaps are not found' },
    { name: 'cues that cut into each other or pass the end', method: 'start and last point of each timed change', covered: timed.length, findings: count('cue-takes-over', 'cue-past-end'), limits: 'cues that wait for a person have no time' },
  ];
  findings.sort((a, b) => byText(a.code, b.code) || byText(a.ids.join(), b.ids.join()) || byText(a.detail, b.detail));
  const kinds = [...new Set(rows.map((r) => r.kind))].sort(byText);
  const body = {
    schema: HANDOFF_SCHEMA, status: 'for-review', purpose: input.purpose,
    source: { projectId: graph.projectId, sceneId: graph.sceneId, takeId: graph.takeId, revision: graph.revision, sceneDigest: graph.sceneDigest, graphDigest: graph.digest, productCommit: graph.productCommit },
    conventions: { units: 'metres, degrees, seconds', axes: 'Y up, right-handed', rotation: 'X, then Y, then Z', positions: 'centre of each box, in the world' },
    inventory: { rows, byKind: Object.fromEntries(kinds.map((k) => [k, rows.filter((r) => r.kind === k).length])) }, assets, lighting, cues, interoperability, findings, checks,
    assumptions: [
      'Every size is the size of a box around the thing.', 'Records that the reader may not see are left out, here without a list of them.', 'A stored value is what somebody entered; it is not a measurement.',
      ...(graph.takeId === null ? ['This is the live scene, not a frozen take: it may change after this was written.'] : []), ...(clock ? [] : ['No readable cue score.']), ...(rows.some((r) => r.fidelity.includes('visual only')) ? ['Some boxes are marked visual only and do not measure what they stand for.'] : []),
    ],
    humanChecks,
  } as const;
  return { ...body, digest: digestJson(body) };
}
