"""Draws one frozen scene with Blender's Cycles on the CPU. Called by src/production/render/offline.ts, which has checked the scene.

    python -I blender.py <folder> <seconds> <process number of the caller>

Reads <folder>/scene.json and the textures it lists. Writes linear.f32 (RGB), mask.i32, still.png and report.json there.
Rows run from the top. The scene has metres and Y up; Blender has Z up.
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
# The caller watches the time, but the caller can die. Then the system ends this process, at once on Linux and in any
# case when the time is up.
signal.alarm(int(sys.argv[2]))
if sys.platform == "linux":
    import ctypes

    ctypes.CDLL(None).prctl(1, signal.SIGKILL)
    # It may have died before the line above.
    if os.getppid() != int(sys.argv[3]):
        sys.exit(4)
folder = os.path.realpath(sys.argv[1])
with open(os.path.join(folder, "scene.json"), "rb") as f:
    raw = f.read()
scene = json.loads(raw)
want = scene["render"]


def stop(code, detail):
    with open(os.path.join(folder, "refused.json"), "w", encoding="utf-8") as out:
        json.dump({"code": code, "detail": detail}, out)
    sys.exit(3)


try:
    import bpy
except ImportError as e:
    stop("RENDERER_MISSING", f"this Python has no Blender module: {e}")
import numpy as np  # noqa: E402
from mathutils import Matrix, Vector  # noqa: E402
from mathutils.bvhtree import BVHTree  # noqa: E402

GPU_KINDS = ("OPTIX", "CUDA", "HIP", "ONEAPI", "METAL")


def z_up(p):
    return Vector((p[0], -p[2], p[1]))


bpy.ops.wm.read_factory_settings(use_empty=True)
import addon_utils  # noqa: E402

addon_utils.enable("cycles")
if want["backend"] != "cpu":
    preferences = bpy.context.preferences.addons["cycles"].preferences
    found = []
    for kind in GPU_KINDS:
        try:
            found += [d.name for d in preferences.get_devices_for_type(kind) if d.type != "CPU"]
        except (TypeError, ValueError):
            pass  # This build does not know the kind.
    if not found:
        stop("DEVICE_UNAVAILABLE", "no GPU that Cycles can use")
    stop("DEVICE_NOT_QUALIFIED", f"drawing on {', '.join(sorted(set(found)))} has never been tested")

s = bpy.context.scene
s.render.engine = "CYCLES"
c = s.cycles
c.device = "CPU"
c.samples = want["samples"]
c.seed = want["seed"]
c.use_adaptive_sampling = False
c.use_denoising = False
c.use_animated_seed = False
c.sample_clamp_direct = c.sample_clamp_indirect = 0
c.blur_glossy = 0
c.max_bounces = c.diffuse_bounces = c.glossy_bounces = want["bounces"]
c.transmission_bounces = c.volume_bounces = 0
# What is seen through counts apart from the bounces. 1024 is the most that Cycles takes.
c.transparent_max_bounces = 1024 if any(m["opacity"] < 1 for m in scene["materials"]) else 0
c.film_exposure = want["exposure"]
c.caustics_reflective = c.caustics_refractive = True
s.render.threads_mode = "FIXED"
s.render.threads = want["threads"]
s.render.resolution_x, s.render.resolution_y, s.render.resolution_percentage = want["width"], want["height"], 100
s.render.film_transparent = False
s.render.dither_intensity = 0
s.render.use_compositing = s.render.use_sequencer = False
s.render.use_stamp = False
for name in dir(s.render):
    if name.startswith("use_stamp_"):
        setattr(s.render, name, False)
s.display_settings.display_device = "sRGB"
s.view_settings.view_transform = "Standard"
s.view_settings.look = "None"
s.view_settings.exposure = 0
s.view_settings.gamma = 1


def shader(material, kind, **values):
    """A material or world with one shader. Returns its nodes, links and shader node."""
    material.use_nodes = True
    tree = material.node_tree
    tree.nodes.clear()
    node = tree.nodes.new(kind)
    out = tree.nodes.new("ShaderNodeOutputWorld" if isinstance(material, bpy.types.World) else "ShaderNodeOutputMaterial")
    tree.links.new(node.outputs[0], out.inputs["Surface"])
    for name, value in values.items():
        node.inputs[name.replace("_", " ")].default_value = value
    return tree, node


world = bpy.data.worlds.new("world")
s.world = world
# The camera sees the background colour. Everything else is lit by the ambient colour.
tree, both = shader(world, "ShaderNodeMixShader")
path = tree.nodes.new("ShaderNodeLightPath")
tree.links.new(path.outputs["Is Camera Ray"], both.inputs[0])
for slot, colour in ((1, scene["ambient"]), (2, scene["background"])):
    node = tree.nodes.new("ShaderNodeBackground")
    node.inputs["Color"].default_value = (*colour, 1)
    tree.links.new(node.outputs[0], both.inputs[slot])

images = {}
used = {m["texture"] for m in scene["materials"]}
for a in scene["assets"]:
    if a["id"] not in used:
        continue
    image = bpy.data.images.load(os.path.join(folder, a["digest"] + ".png"))
    image.colorspace_settings.name = "sRGB" if a["colorSpace"] == "srgb" else "Non-Color"
    image.alpha_mode = "NONE"
    if tuple(image.size) == (0, 0):
        stop("ASSET_UNREADABLE", a["id"])
    images[a["id"]] = image

materials = {}
for m in scene["materials"]:
    material = bpy.data.materials.new(m["id"])
    colour = (*m["color"], 1)
    if m["kind"] == "matte":
        tree, node = shader(material, "ShaderNodeBsdfDiffuse", Color=colour, Roughness=0)
        slot = node.inputs["Color"]
    elif m["kind"] == "glow":
        tree, node = shader(material, "ShaderNodeEmission", Color=colour, Strength=1)
        slot = node.inputs["Color"]
    else:
        tree, node = shader(material, "ShaderNodeBsdfPrincipled", Base_Color=colour, Roughness=m["roughness"], Metallic=m["metallic"], IOR=1.5)
        slot = node.inputs["Base Color"]
    if m["texture"] is not None:
        texture = tree.nodes.new("ShaderNodeTexImage")
        texture.image = images[m["texture"]]
        texture.extension = "EXTEND"
        texture.interpolation = "Closest"
        times = tree.nodes.new("ShaderNodeVectorMath")
        times.operation = "MULTIPLY"
        tree.links.new(texture.outputs["Color"], times.inputs[0])
        times.inputs[1].default_value = m["color"]
        tree.links.new(times.outputs[0], slot)
    if m["opacity"] < 1:
        out = next(n for n in tree.nodes if n.type == "OUTPUT_MATERIAL")
        clear, mix = tree.nodes.new("ShaderNodeBsdfTransparent"), tree.nodes.new("ShaderNodeMixShader")
        mix.inputs[0].default_value = m["opacity"]
        tree.links.new(clear.outputs[0], mix.inputs[1])
        tree.links.new(node.outputs[0], mix.inputs[2])
        tree.links.new(mix.outputs[0], out.inputs["Surface"])
    materials[m["id"]] = material

objects = []
for o in scene["objects"]:
    mesh = bpy.data.meshes.new(o["id"])
    mesh.from_pydata([z_up(p) for p in o["positions"]], [], o["triangles"])
    if o["uvs"] is not None:
        layer = mesh.uv_layers.new(name="uv")
        for loop in mesh.loops:
            u, v = o["uvs"][loop.vertex_index]
            layer.data[loop.index].uv = (u, 1 - v)
    mesh.materials.append(materials[o["material"]])
    thing = bpy.data.objects.new(o["id"], mesh)
    s.collection.objects.link(thing)
    objects.append(thing)


def look(thing, position, target):
    """Turns a camera or lamp, which look along their own -Z."""
    # Subtracted before Blender rounds to 32 bits, or a near target far from the origin would be lost.
    a, forward = z_up(position), z_up([t - p for p, t in zip(position, target)]).normalized()
    side = forward.cross(Vector((0, 0, 1)))
    # Straight up or down has no side of its own: take the scene's X, as the product does.
    side = side.normalized() if side.length > 1e-9 else Vector((1, 0, 0))
    up = side.cross(forward)
    thing.matrix_world = Matrix(((side.x, up.x, -forward.x, a.x), (side.y, up.y, -forward.y, a.y), (side.z, up.z, -forward.z, a.z), (0, 0, 0, 1)))


lamps = []
for x in scene["lights"]:
    lamp = bpy.data.lights.new(x["id"], {"point": "POINT", "spot": "SPOT", "sun": "SUN"}[x["kind"]])
    lamp.color = x["color"]
    if x["kind"] == "sun":
        lamp.angle = 0
        # Lux on a surface that faces it.
        lamp.energy = x["intensity"]
    else:
        lamp.shadow_soft_size = 0
        # Blender takes the power of a source that shines all round: 4π times the intensity.
        lamp.energy = x["intensity"] * 4 * math.pi
    if x["kind"] == "spot":
        lamp.spot_size = math.radians(x["coneDeg"])
        lamp.spot_blend = x["softness"]
    thing = bpy.data.objects.new(x["id"], lamp)
    s.collection.objects.link(thing)
    look(thing, x["position"], x["target"] or [x["position"][0], x["position"][1] - 1, x["position"][2]])
    lamps.append(thing)

given = scene["camera"]
lens = bpy.data.cameras.new("camera")
lens.sensor_fit = "VERTICAL"
lens.angle_y = math.radians(given["verticalFovDeg"])
lens.clip_start = given["near"]
lens.clip_end = given["far"] or 1e6
camera = bpy.data.objects.new("camera", lens)
s.collection.objects.link(camera)
look(camera, given["position"], given["target"])
s.camera = camera


def overlap(p, q, normal):
    """Whether two triangles in one plane share more than an edge."""
    size = max((p[i] - p[0]).length for i in (1, 2))
    for t in (p, q):
        for i in range(3):
            across = normal.cross(t[(i + 1) % 3] - t[i]).normalized()
            a, b = [across.dot(v - p[0]) for v in p], [across.dot(v - p[0]) for v in q]
            if min(max(a), max(b)) - max(min(a), min(b)) <= 1e-5 * size:
                return False
    return True


# Triangles compared with a neighbour, and pixels looked through inside the places found.
MOST_PAIRS, MOST_PIXELS = 10_000_000, 400_000


def cut(shape, inside):
    """The part of a convex polygon where a linear function is not negative."""
    out, values = [], [inside(v) for v in shape]
    for i, (v, now) in enumerate(zip(shape, values)):
        last = values[i - 1]
        if (now < 0) != (last < 0):
            out.append(shape[i - 1].lerp(v, last / (last - now)))
        if now >= 0:
            out.append(v)
    return out


def refuse_coinciding():
    """Two surfaces in the same place shade each other and turn black. What the camera sees of them is refused. A case
    that stands on the floor is fine: nobody sees where they touch. Goes on behind what is see-through.

    Looks through a grid of at most 40,000 pixels first. Then finds the places from the triangles, however narrow, and
    looks through every pixel in them. Both have limits, and the answer says whether they were enough."""
    corners, faces, owner, clear = [], [], [], {m["id"] for m in scene["materials"] if m["opacity"] < 1}
    clear = {o["id"] for o in scene["objects"] if o["material"] in clear}
    for o in scene["objects"]:
        first = len(corners)
        corners += [z_up(p) for p in o["positions"]]
        faces += [[first + i for i in t] for t in o["triangles"]]
        owner += [o["id"]] * len(o["triangles"])
    tree, turn, start = BVHTree.FromPolygons(corners, faces, all_triangles=True), camera.matrix_world.to_3x3(), camera.matrix_world.translation
    w, h = want["width"], want["height"]
    step, reach = max(1, math.ceil(math.sqrt(w * h / 40_000))), math.tan(lens.angle_y / 2)
    looked = set()

    def slack(place):
        return 1e-6 + 4e-7 * (place.length + (place - start).length)

    def seen(x, y):
        """The two surfaces in one place that the camera sees there."""
        ray = turn @ Vector((((2 * x + 1) / w - 1) * reach * w / h, (1 - (2 * y + 1) / h) * reach, -1))
        begin = start + ray * lens.clip_start
        while True:
            place, normal, face, _ = tree.ray_cast(begin, ray)
            if place is None:
                return None
            near = slack(place)
            for _, other_normal, other, _ in tree.find_nearest_range(place, near):
                if other != face and abs(normal.dot(other_normal)) > 0.99999 and overlap([corners[i] for i in faces[face]], [corners[i] for i in faces[other]], normal):
                    return owner[face], owner[other]
            if owner[face] not in clear:
                return None
            begin = place + ray.normalized() * 2 * near

    def look_at(x, y):
        looked.add((x, y))
        if two := seen(x, y):
            stop("SURFACES_COINCIDE", f"{two[0]} and {two[1]} lie in the same place, seen at pixel {x}, {y}")

    for y in range(step // 2, h, step):
        for x in range(step // 2, w, step):
            look_at(x, y)

    shapes = [[Vector(corners[i]) for i in f] for f in faces]
    normals = [(b - a).cross(c - a).normalized() for a, b, c in shapes]
    middles = [(a + b + c) / 3 for a, b, c in shapes]
    sizes = [max((v - m).length for v in shape) for shape, m in zip(shapes, middles)]
    forward, back = turn @ Vector((0, 0, -1)), turn.transposed()
    pairs = places = narrow = 0
    complete, most = True, len(looked) + MOST_PIXELS
    # Each two are met from the smaller one, whose neighbourhood holds few others.
    for face in sorted(range(len(faces)), key=lambda i: (sizes[i], i)):
        shape, normal = shapes[face], normals[face]
        around = tree.find_nearest_range(middles[face], sizes[face] + max(slack(v) for v in shape))
        pairs += len(around)
        if pairs > MOST_PAIRS:
            complete = False
            break
        for _, _, other, _ in around:
            if (sizes[other], other) <= (sizes[face], face) or abs(normal.dot(normals[other])) <= 0.99999 or not overlap(shape, shapes[other], normal):
                continue
            both, flat, a = shape, normals[other], shapes[other]
            for i in range(3):
                inward = flat.cross(a[(i + 1) % 3] - a[i])
                both = cut(both, lambda v: inward.dot(v - a[i]))
            both = cut(both, lambda v: forward.dot(v - start) - lens.clip_start)
            if len(both) < 3:
                continue
            gaps = [flat.dot(v - a[0]) for v in both]
            if max(min(gaps), -max(gaps)) > max(slack(v) for v in both):
                continue
            places += 1
            flatly = [back @ (v - start) for v in both]
            spots = [((v.x / -v.z / (reach * w / h) + 1) * w / 2 - 0.5, (1 - v.y / -v.z / reach) * h / 2 - 0.5) for v in flatly]
            inside = 0
            for y in range(max(0, math.ceil(min(v[1] for v in spots))), min(h - 1, math.floor(max(v[1] for v in spots))) + 1):
                across = [p[0] + (q[0] - p[0]) * (y - p[1]) / (q[1] - p[1]) for p, q in zip(spots, spots[1:] + spots[:1]) if p[1] != q[1] and min(p[1], q[1]) <= y <= max(p[1], q[1])]
                if not across:
                    continue
                for x in range(max(0, math.ceil(min(across))), min(w - 1, math.floor(max(across))) + 1):
                    inside += 1
                    if (x, y) in looked:
                        continue
                    if len(looked) >= most:
                        complete = False
                        break
                    look_at(x, y)
            if not inside:
                # Between the middles of the pixels, so it darkens a part of a pixel at most.
                x, y = (sum(v[k] for v in spots) / len(spots) for k in (0, 1))
                narrow += -0.5 <= x <= w - 0.5 and -0.5 <= y <= h - 0.5 and seen(x, y) is not None
    return {"complete": complete, "places": places, "pixels": len(looked), "narrow": narrow}


coincidence = refuse_coinciding()
built = time.perf_counter()


def draw(name, kind, depth):
    s.render.image_settings.file_format = kind
    s.render.image_settings.color_mode = "RGB"
    s.render.image_settings.color_depth = depth
    s.render.filepath = os.path.join(folder, name)
    if bpy.ops.render.render(write_still=True) != {"FINISHED"}:
        stop("RENDER_FAILED", name)


def pixels(name):
    image = bpy.data.images.load(os.path.join(folder, name))
    image.colorspace_settings.name = "Non-Color"
    w, h = image.size
    flat = np.empty(w * h * image.channels, dtype=np.float32)
    image.pixels.foreach_get(flat)
    return flat.reshape(h, w, image.channels)[::-1, :, :3]


draw("linear.exr", "OPEN_EXR", "32")
# The same pixels as a picture for people: the sRGB curve, no tone curve.
s.render.image_settings.file_format = "PNG"
s.render.image_settings.color_mode = "RGB"
s.render.image_settings.color_depth = "8"
bpy.data.images["Render Result"].save_render(os.path.join(folder, "still.png"), scene=s)
drawn = time.perf_counter()

# Blender writes the render time into the file as text. Without text, equal pictures are equal files.
with open(os.path.join(folder, "still.png"), "rb") as f:
    file = f.read()
kept, at = [file[:8]], 8
while at < len(file):
    end = at + 12 + int.from_bytes(file[at:at + 4], "big")
    if file[at + 4:at + 8] not in {b"tEXt", b"zTXt", b"iTXt", b"tIME"}:
        kept.append(file[at:end])
    at = end
with open(os.path.join(folder, "still.png"), "wb") as f:
    f.write(b"".join(kept))

# The mask: each object glows with its own number, seen through the middle of each pixel.
for index, thing in enumerate(objects):
    number = bpy.data.materials.new(f"number {index}")
    shader(number, "ShaderNodeEmission", Color=(index + 1,) * 3 + (1,), Strength=1)
    thing.data.materials[0] = number
for lamp in lamps:
    lamp.hide_render = True
shader(world, "ShaderNodeBackground", Color=(0, 0, 0, 1))
c.samples, c.max_bounces, c.film_exposure = 1, 0, 1
c.pixel_filter_type, c.filter_width = "BOX", 0.01
draw("mask.exr", "OPEN_EXR", "32")
linear, mask = pixels("linear.exr"), pixels("mask.exr")[:, :, 0]
if linear.shape != (want["height"], want["width"], 3) or not np.isfinite(linear).all():
    stop("RENDER_FAILED", "the picture has another size or values that are not finite")
number = np.rint(mask)
if np.abs(mask - number).max() > 1e-3 or number.max() > len(objects):
    stop("RENDER_FAILED", "the mask holds something that is no object number")
np.maximum(linear, 0).astype("<f4").tofile(os.path.join(folder, "linear.f32"))
(number.astype("<i4") - 1).tofile(os.path.join(folder, "mask.i32"))
done = time.perf_counter()

try:
    with open("/proc/cpuinfo", encoding="utf-8") as f:
        processor = next((line.split(":", 1)[1].strip() for line in f if line.startswith("model name")), platform.machine())
except OSError:
    processor = platform.processor() or platform.machine()
# The system also counts what the caller held when it started this process. Linux knows the peak of this program alone.
peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (1 if sys.platform == "darwin" else 1024)
if sys.platform == "linux":
    with open("/proc/self/status", encoding="ascii") as f:
        peak = next(int(line.split()[1]) * 1024 for line in f if line.startswith("VmHWM"))
with open(os.path.join(folder, "report.json"), "w", encoding="utf-8") as out:
    json.dump({
        "sceneSha256": hashlib.sha256(raw).hexdigest(),
        "renderer": {"name": "Blender Cycles", "version": bpy.app.version_string, "build": bpy.app.build_hash.decode()},
        "runtime": {"name": "python", "version": platform.python_version(), "os": f"{platform.system()} {platform.release()} {platform.machine()}"},
        "processor": processor,
        "threads": want["threads"],
        "coincidence": coincidence,
        "seconds": {"build": built - began, "draw": drawn - built, "mask": done - drawn},
        "peakMemoryBytes": peak,
    }, out)
# Blender's own shutdown can hang or crash after the work is done.
sys.stdout.flush()
os._exit(0)
