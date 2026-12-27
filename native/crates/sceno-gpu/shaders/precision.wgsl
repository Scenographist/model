// Six operations on values that the compiler cannot know. The host compares the bits with its own f32 results.
@group(0) @binding(0) var<uniform> batch: vec4<u32>;
@group(0) @binding(1) var<storage, read> pairs: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read_write> results: array<u32>;

@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= batch.x) { return; }
  let a = pairs[i].x;
  let b = pairs[i].y;
  results[i * 5u] = bitcast<u32>(a + b);
  results[i * 5u + 1u] = bitcast<u32>(a - b);
  results[i * 5u + 2u] = bitcast<u32>(a * b);
  results[i * 5u + 3u] = bitcast<u32>(a / b);
  results[i * 5u + 4u] = bitcast<u32>(sqrt(abs(a)));
}
