// Pinned Product fixtures. The authored benchmark oracles are not inputs to projection.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contract } from '../../../../tests/scene/support.ts';
import { exhibition, project, records, take } from '../../../../tests/scene/graph/support.ts';
import { canonical } from '../../../../src/product/index.ts';

const table = JSON.parse(readFileSync(new URL('../../../../contracts/experience/affect/hypotheses/benchmarks.v1.json', import.meta.url), 'utf8'));
const pin = await contract();
const { score48ToLegacy } = await pin.modules.load('shared/playback/score48.ts');
const { validateExperiencePlan } = await pin.modules.load('shared/lens/experience/schema.ts');
const S = 48_000;
const output = process.argv[2];
if (!output) throw Error('Name the destination for the six benchmark fixture shards.');
mkdirSync(output, {recursive: true});
const groups = {};
const points = [-7, -4, 1, 7];

for (const row of table.cases) {
  const snapshot = exhibition(3, (s) => {
    s.id = row.id;
    s.projectId = 'experience-specialist';
    s.title = row.id;
    s.discipline = row.discipline;
    s.bounds = { width: row.width, depth: row.depth, height: 7 };
    s.objects[0].position.z = -row.depth/2 + 0.3;
    s.objects[1].position.z = -row.depth/2 + 0.3;
    s.objects[2].asset = 'synthetic-tone';
    s.objects[3].position.x = 4 + row.offset / 2;
    s.objects[2].size.width = 0.7 + row.offset / 4;
    s.objects[2].name = 'Approach display';
    s.objects[3].name = 'Focus display';
    const layout = s.settings['lens-experience'];
    const rect = (x0,z0,x1,z1) => [{x:x0,z:z0},{x:x1,z:z0},{x:x1,z:z1},{x:x0,z:z1}];
    const x = row.width/2 - 0.5;
    const z = row.depth/2 - 0.5;
    layout.venue = rect(-x,-z,x,z);
    layout.zones[0].outline = rect(-x+0.2,-z+0.2,0,z-0.2);
    layout.zones[1].outline = rect(0,-z+0.2,x-0.2,z-0.2);
    layout.routes = ['main', 'quiet'].map((name, i) => ({
      id: name, name, points: points.map((x) => ({x, z: i + (row.width % 3) - 2})), targetWidthM: 1.5, assumedSpeedMps: 1,
      waypointIds: points.map((_, n) => name + '-p' + n), segmentIds: points.slice(1).map((_, n) => name + '-s' + n),
      stopIds: points.map((_, n) => name + '-stop' + n), zoneIds: points.map((x) => x < 0 ? 'zone-a' : 'zone-b'),
    }));
    s.settings['parts-materials'].materials.push({id:'mat-blue',name:'Blue coat',color:'#537796',roughness:0.65,metalness:0});
    validateExperiencePlan(layout, s);
    s.settings['playback-score'] = {
      version: 2, ticksPerSecond: S, frameRate: {num:25,den:1}, durationTicks: 8*S, loop:null,
      tracks: [
        {id:'wash',target:{kind:'light',id:'bar-1'},param:'intensity',base:0},
        {id:'tone',target:{kind:'media',id:'synthetic-tone'},param:'gain',base:0},
      ],
      cues: [
        {id:'wash-up',order:0,trigger:{type:'time',at:4*S},changes:[{trackId:'wash',curve:'step',points:[{at:0,value:0.5}]}]},
        {id:'tone-start',order:1,trigger:{type:'time',at:4*S},changes:[{trackId:'tone',curve:'step',points:[{at:0,value:0.2}]}]},
        {id:'visit',order:2,trigger:{type:'zone-entry',zoneId:'zone-b',after:0,rearm:'once'},changes:[]},
      ],
    };
  });
  const takeId = row.id + '-3';
  const graph = await project(records({
    projectId:snapshot.projectId, sceneId:row.id, live:snapshot, takes:[take(takeId,snapshot,{sceneId:row.id})],
    grants:[{record:'scene',id:row.id,status:'granted',reference:'fixture-scene'},{record:'take',id:takeId,status:'granted',reference:'fixture-take'}],
  }), takeId);
  const timeline = {schema:'scenographist.timeline/v1',score:score48ToLegacy(snapshot.settings['playback-score'])};
  const {id, revision, discipline, bounds, objects} = snapshot;
  const scene = {id, revision, discipline, bounds, objects: objects.map(({provenance: _provenance, ...o}) => o)};
  (groups[row.venue] ??= []).push({id:row.id,graph,timeline,scene});
}
for (const [venue, values] of Object.entries(groups)) {
  writeFileSync(join(output, venue + '.v1.json'), canonical(values) + '\n');
}
