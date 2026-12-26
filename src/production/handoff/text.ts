/** The dossier as Markdown for people. Names come from the scene, so nothing in them may act as markup. */
import type { Dossier, Vec } from './contract.ts';

const safe = (v: unknown): string => String(v ?? '–').replace(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/[\\`*_{}[\]<>()#|~!&@]/g, (c) => `&#${c.charCodeAt(0)};`).replace(/:\/\//g, '&#58;//').replace(/www\./gi, (w) => `${w.slice(0, 3)}&#46;`);
const table = (head: readonly string[], rows: readonly (readonly unknown[])[]): string => (rows.length ? [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(safe).join(' | ')} |`)].join('\n') : 'None.');
const at = (v: Vec) => `${v.x}, ${v.y}, ${v.z}`, many = (v: readonly string[]) => (v.length ? v.join('; ') : null);

export function handoffText(d: Dossier): string {
  const s = d.source;
  return `# Handoff for review

**This is not an approval.** ${d.findings.length} findings and ${d.humanChecks.length} questions for qualified people are open.

Purpose, as stated by the person who asked for this: ${safe(d.purpose)}

Scene ${safe(s.sceneId)}, revision ${s.revision}, ${s.takeId === null ? 'live' : `take ${safe(s.takeId)}`}. Scene digest \`${s.sceneDigest}\`. Dossier digest \`${d.digest}\`. Product \`${s.productCommit}\`.

Units: ${d.conventions.units}. Axes: ${d.conventions.axes}. Turns: ${d.conventions.rotation}. Positions: ${d.conventions.positions}.

## Findings

${table(['What', 'Things', 'Detail'], d.findings.map((f) => [f.code, many(f.ids), f.detail]))}

## Questions for qualified people

${table(['Who', 'Question', 'Things'], d.humanChecks.map((h) => [h.role, h.question, many(h.ids)]))}

## Assumptions

${d.assumptions.map((a) => `- ${safe(a)}`).join('\n')}

## Inventory

${table(['Id', 'Name', 'Kind', 'Parent', 'Mounted on', 'Position', 'Width × depth × height', 'Turn', 'Material', 'Shown', 'Basis'], d.inventory.rows.map((r) => [r.id, r.name, r.kind, r.parent, r.mountedOn, at(r.positionM), `${r.sizeM.width} × ${r.sizeM.depth} × ${r.sizeM.height}`, at(r.rotationDeg), r.material, r.visible ? 'yes' : 'no', r.fidelity]))}

## Files

${table(['File', 'Used by', 'SHA-256', 'Rights', 'Why'], d.assets.map((a) => [a.file, many(a.usedBy), a.sha256, a.rights, many(a.reasons)]))}

## Lighting

${table(['Id', 'Name', 'Type', 'Colour', 'Beam', 'Mounted on', 'Focus', 'Throw', 'Mode', 'Address'], d.lighting.map((l) => [l.id, l.name, l.type, l.colour, `${l.beamDeg}°`, l.mountedOn, at(l.focusM), `${l.throwM} m`, l.mode, [`${l.universe}.${l.address}`, ...l.moreAddresses].join('; ')]))}

## Cues

${table(['Id', 'Name', 'Trigger', 'Second', 'Changes'], d.cues.map((c) => [c.id, c.name, c.trigger, c.seconds, many(c.changes.map((x) => `${x.param} of ${x.target}${x.overSeconds === null ? '' : ` over ${x.overSeconds} s`}`))]))}

## Exchange formats

${table(['Format', 'Does not carry', 'May change', 'Pinned applications', 'Application run', 'Why', 'Losses', 'Not read'], d.interoperability.map((i) => [i.format, many(i.notCarried), many(i.mayChange), many(i.receivers), i.application, i.why, many(i.losses), many(i.unread)]))}

## Checks

${table(['Check', 'State', 'Method', 'Covered', 'Findings', 'Limits'], d.checks.map((c) => [c.name, c.state, c.method, c.covered, c.findings, c.limits]))}
`;
}
