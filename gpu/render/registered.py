"""Draws the passes of one registered scene (#292) with Blender's Cycles on the CPU.

    python -I gpu/render/registered.py <scenes.json> <scene> <width> <new folder> [threads]

Writes rgb, depth, normal and object as raw files and capture.json, in the form that docs/ml/registered-scenes.md
describes. It works out places and turns by itself and shares no code with the reference that judges it.
Only for the scenes of this repository: it runs without the sandbox of src/production/render.
"""
import hashlib
import json
import math
import os
import platform
import resource
import signal
import sys
import time

began = time.perf_counter()
signal.alarm(600)
source, name, width, folder = sys.argv[1], sys.argv[2], int(sys.argv[3]), os.path.abspath(sys.argv[4])
threads = int(sys.argv[5]) if len(sys.argv) > 5 else 4
with open(source, "rb") as f:
    contract = json.load(f)
scene = next((s for s in contract["scenes"] if s["id"] == name), None)
if scene is None or [width, width * 3 // 4] not in contract["resolutions"]:
    sys.exit(f"no such scene or size: {name}, {width}")
height, k, want = width * 3 // 4, width / contract["resolutions"][0][0], contract["renderer"]
try:
    import bpy
except ImportError as e:
    sys.exit(f"RENDERER_MISSING: this Python has no Blender module: {e}")
import numpy as np  # noqa: E402
from mathutils import Matrix, Vector  # noqa: E402

if not bpy.app.version_string.startswith(want["version"]):
    sys.exit(f"RENDERER_UNKNOWN: the scenes were frozen with {want['version']}, and this is {bpy.app.version_string}")
os.makedirs(folder)  # Refuses to write over an older result.

# Blender has Z up: (x, y, z) here is (x, -z, y) there.
turn = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
bpy.ops.wm.read_factory_settings(use_empty=True)
import addon_utils  # noqa: E402

addon_utils.enable("cycles")
s = bpy.context.scene
s.render.engine = "CYCLES"
c = s.cycles
c.device = "CPU"
c.seed, c.samples = want["seed"], want["samples"]
c.use_adaptive_sampling = c.use_denoising = c.use_animated_seed = False
c.sample_clamp_direct = c.sample_clamp_indirect = 0
c.max_bounces = c.diffuse_bounces = want["bounces"]
s.render.threads_mode, s.render.threads = "FIXED", threads
s.render.resolution_x, s.render.resolution_y, s.render.resolution_percentage = width, height, 100
s.render.dither_intensity = 0
s.render.use_compositing = s.render.use_sequencer = False
s.view_settings.view_transform = "Standard"
s.render.image_settings.file_format, s.render.image_settings.color_mode, s.render.image_settings.color_depth = "OPEN_EXR", "RGB", "32"


def glow(target, colour):
    """Makes a material or the world shine in one colour. Returns its nodes and links."""
    target.use_nodes = True
    tree = target.node_tree
    tree.nodes.clear()
    world = isinstance(target, bpy.types.World)
    node = tree.nodes.new("ShaderNodeBackground" if world else "ShaderNodeEmission")
    node.inputs["Color"].default_value = (*colour, 1)
    tree.links.new(node.outputs[0], tree.nodes.new("ShaderNodeOutputWorld" if world else "ShaderNodeOutputMaterial").inputs["Surface"])
    return tree, node


s.world = bpy.data.worlds.new("world")
glow(s.world, want["ambient"])
things = []
for o in scene["objects"]:
    points, faces = [], []
    for b in o["boxes"]:
        first, angle = len(points), math.radians(b["yawDeg"])
        for i in range(8):
            x, y, z = [size * (0.5 if i >> axis & 1 else -0.5) for axis, size in enumerate(b["size"])]
            points.append((b["center"][0] + x * math.cos(angle) + z * math.sin(angle), b["center"][1] + y, b["center"][2] - x * math.sin(angle) + z * math.cos(angle)))
        faces += [[first + i for i in face] for face in ((0, 4, 6, 2), (1, 3, 7, 5), (0, 1, 5, 4), (2, 6, 7, 3), (0, 2, 3, 1), (4, 5, 7, 6))]
    mesh = bpy.data.meshes.new(o["name"])
    mesh.from_pydata([turn @ Vector(p) for p in points], [], faces)
    material = bpy.data.materials.new(o["name"])
    material.use_nodes = True
    tree = material.node_tree
    tree.nodes.clear()
    matte = tree.nodes.new("ShaderNodeBsdfDiffuse")
    matte.inputs["Color"].default_value = (*o["color"], 1)
    tree.links.new(matte.outputs[0], tree.nodes.new("ShaderNodeOutputMaterial").inputs["Surface"])
    mesh.materials.append(material)
    thing = bpy.data.objects.new(o["name"], mesh)
    s.collection.objects.link(thing)
    things.append((o["id"], thing))


def aim(thing, place, direction):
    thing.matrix_world = Matrix.LocRotScale(turn @ Vector(place), (turn.to_3x3() @ Vector(direction)).to_track_quat("-Z", "Y"), None)


for i, x in enumerate(scene["lights"]):
    lamp = bpy.data.lights.new(f"lamp {i}", x["kind"].upper())
    lamp.color = x["color"]
    thing = bpy.data.objects.new(f"lamp {i}", lamp)
    s.collection.objects.link(thing)
    if x["kind"] == "sun":
        lamp.energy, lamp.angle = x["intensity"], 0
        aim(thing, (0, 0, 0), x["direction"])
    else:
        lamp.energy, lamp.shadow_soft_size = x["intensity"] * 4 * math.pi, 0
        lamp.spot_size, lamp.spot_blend = math.radians(x["coneDeg"]), 0
        aim(thing, x["position"], [t - p for p, t in zip(x["position"], x["target"])])

given = scene["camera"]
lens = bpy.data.cameras.new("camera")
lens.sensor_fit = "HORIZONTAL"
lens.lens = given["fx"] * k * lens.sensor_width / width
lens.shift_x, lens.shift_y = 0.5 - given["cx"] * k / width, (given["cy"] * k - height / 2) / width
lens.clip_start, lens.clip_end = given["near"], given["far"]
camera = bpy.data.objects.new("camera", lens)
s.collection.objects.link(camera)
camera.matrix_world = turn @ Matrix(given["worldFromCamera"])
s.camera = camera

seconds = {"build": time.perf_counter() - began}


def draw(label, parts):
    """Draws the scene as it is now. Rows from the top."""
    start, path = time.perf_counter(), os.path.join(folder, f"{label}.exr")
    s.render.filepath = path
    bpy.ops.render.render(write_still=True)
    image = bpy.data.images.load(path)
    image.colorspace_settings.name = "Non-Color"
    flat = np.empty(width * height * image.channels, dtype=np.float32)
    image.pixels.foreach_get(flat)
    os.remove(path)
    seconds[label] = time.perf_counter() - start
    return flat.reshape(height, width, image.channels)[::-1, :, :parts]


rgb = np.maximum(draw("rgb", 3), 0)
# The other passes are drawn as light: every surface glows with the value that belongs to it. One ray goes through the
# middle of each pixel, so no value is a mixture of two surfaces.
c.samples, c.max_bounces = 1, 0
c.pixel_filter_type, c.filter_width = "BOX", 0.01
glow(s.world, (0, 0, 0))
for _, thing in things:
    tree, node = glow(thing.data.materials[0], (0, 0, 0))
    tree.links.new(tree.nodes.new("ShaderNodeCameraData").outputs["View Z Depth"], node.inputs["Color"])
depth = draw("depth", 1)[:, :, 0]
for _, thing in things:
    tree, node = glow(thing.data.materials[0], (0, 0, 0))
    # Light cannot be negative, so -1 to 1 becomes 0 to 1.
    half = tree.nodes.new("ShaderNodeVectorMath")
    half.operation = "MULTIPLY_ADD"
    half.inputs[1].default_value = half.inputs[2].default_value = (0.5, 0.5, 0.5)
    tree.links.new(tree.nodes.new("ShaderNodeNewGeometry").outputs["True Normal"], half.inputs[0])
    tree.links.new(half.outputs[0], node.inputs["Color"])
normal = draw("normal", 3) * 2 - 1
for number, thing in things:
    glow(thing.data.materials[0], (number,) * 3)
number = np.rint(draw("object", 1)[:, :, 0]).astype("<i4")
normal = np.stack([normal[:, :, 0], normal[:, :, 2], -normal[:, :, 1]], -1)
normal[number == 0] = 0

files = {}
for label, data in (("rgb", rgb), ("depth", depth), ("normal", normal), ("object", number)):
    raw = data.astype("<i4" if label == "object" else "<f4").tobytes()
    with open(os.path.join(folder, f"{label}.bin"), "wb") as f:
        f.write(raw)
    files[label] = hashlib.sha256(raw).hexdigest()
with open("/proc/cpuinfo", encoding="utf-8") if sys.platform == "linux" else open(os.devnull, encoding="utf-8") as f:
    processor = next((line.split(":", 1)[1].strip() for line in f if line.startswith("model name")), platform.machine())
with open(os.path.join(folder, "capture.json"), "w", encoding="utf-8") as f:
    json.dump({
        "schema": "scenographist.registered-capture.v1", "scene": scene["id"], "revision": scene["revision"], "width": width, "height": height, "rgbKind": "lit", "files": files,
        "about": {
            "source": "renderer", "evidence": "synthetic", "renderer": want["name"], "version": bpy.app.version_string, "build": bpy.app.build_hash.decode(), "device": "cpu", "processor": processor,
            "threads": threads, "seed": want["seed"], "samples": want["samples"], "seconds": {n: round(v, 3) for n, v in seconds.items()},
            "peakMemoryBytes": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (1 if sys.platform == "darwin" else 1024),
        },
    }, f, indent=1)
# Blender's own shutdown can hang or crash after the work is done.
sys.stdout.flush()
os._exit(0)
