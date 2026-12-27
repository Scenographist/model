// The nearest box that each ray meets, or the word that this device cannot tell.
//
// Every value here was rounded to f32, so each crossing is kept as an interval that holds the f64 value. `slack` is
// 8 units in the last place of the largest part, where about 3 are needed. A ray whose answer depends on where in an
// interval the value lies is marked, and the host decides it in f64. All values are bounded by the host.
struct Batch { first: u32, rays: u32, boxes: u32, spare: u32 }
struct Ray { origin: vec3<f32>, t_max: f32, inverse: vec3<f32>, spare: f32 }
struct Box { low: vec4<f32>, high: vec4<f32> }
@group(0) @binding(0) var<uniform> batch: Batch;
@group(0) @binding(1) var<storage, read> rays: array<Ray>;
@group(0) @binding(2) var<storage, read> boxes: array<Box>;
@group(0) @binding(3) var<storage, read_write> answers: array<vec2<u32>>;

const NONE = 0xffffffffu;
const FAR = 0x1p+120f;

@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= batch.rays) { return; }
  let ray = rays[batch.first + id.x];
  let scale = abs(ray.inverse);
  // The host sends 0 for a direction without a part along this axis.
  let parallel = ray.inverse == vec3<f32>(0.0);
  let t_low = ray.t_max * (1.0 - 0x1p-20f);
  let t_high = ray.t_max * (1.0 + 0x1p-20f);

  var best = NONE; var best_high = FAR;               // certain hits: the smallest upper end
  var lowest = FAR; var lowest_at = NONE;             // possible hits: the two smallest lower ends
  var second = FAR;
  var inside = NONE;                                  // the first box that certainly holds the origin
  var perhaps_inside = NONE;                          // the first other box that could give t = 0

  for (var i = 0u; i < batch.boxes; i++) {
    let low = boxes[i].low.xyz;
    let high = boxes[i].high.xyz;
    let slack_low = (abs(low) + abs(ray.origin)) * 0x1p-20f + 0x1p-100f;
    let slack_high = (abs(high) + abs(ray.origin)) * 0x1p-20f + 0x1p-100f;
    let a = (low - ray.origin) * ray.inverse;
    let b = (high - ray.origin) * ray.inverse;
    let ea = slack_low * scale + 0x1p-120f;
    let eb = slack_high * scale + 0x1p-120f;

    // Along a parallel axis the ray is between the two faces for every t, or for none.
    let surely_between = ray.origin >= low + slack_low & ray.origin <= high - slack_high;
    let perhaps_between = ray.origin >= low - slack_low & ray.origin <= high + slack_high;
    if (any(parallel & !perhaps_between)) { continue; }

    let forward = ray.inverse > vec3<f32>(0.0);
    let near_low = select(select(b - eb, a - ea, forward), vec3<f32>(-FAR), parallel);
    let near_high = select(select(b + eb, a + ea, forward), vec3<f32>(-FAR), parallel);
    let far_low = select(select(a - ea, b - eb, forward), vec3<f32>(FAR), parallel);
    let far_high = select(select(a + ea, b + eb, forward), vec3<f32>(FAR), parallel);

    let enter_low = max(0.0, max(near_low.x, max(near_low.y, near_low.z)));
    let enter_high = max(0.0, max(near_high.x, max(near_high.y, near_high.z)));
    let exit_low = min(far_low.x, min(far_low.y, far_low.z));
    let exit_high = min(far_high.x, min(far_high.y, far_high.z));
    if (enter_low > min(exit_high, t_high) || exit_high < 0.0) { continue; }

    // Entering and leaving through the same axis are always in order, also for a box without thickness.
    let across = near_high.x <= min(far_low.y, far_low.z) && near_high.y <= min(far_low.x, far_low.z) && near_high.z <= min(far_low.x, far_low.y);
    let certain = across && exit_low >= 0.0 && enter_high <= t_low && !any(parallel & !surely_between);

    if (enter_low < lowest) { second = lowest; lowest = enter_low; lowest_at = i; }
    else if (enter_low < second) { second = enter_low; }
    if (certain && enter_high < best_high) { best = i; best_high = enter_high; }
    if (certain && enter_high == 0.0) { inside = min(inside, i); }
    else if (enter_low == 0.0) { perhaps_inside = min(perhaps_inside, i); }
  }

  var unsure = 0u;
  if (inside != NONE) {
    best = inside;
    if (perhaps_inside < inside) { unsure = 1u; }
  } else if (best == NONE) {
    if (lowest_at != NONE) { unsure = 1u; }
  } else {
    let rival = select(lowest, second, lowest_at == best);
    if (rival <= best_high) { unsure = 1u; }
  }
  answers[batch.first + id.x] = vec2<u32>(best, unsure);
}
