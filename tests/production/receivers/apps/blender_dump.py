"""Runs inside Blender: opens one file with the importer's default options and writes down what is in the scene.

    python -I blender_dump.py -- <file> <out.json> [<file to export again>]
    blender --background --factory-startup --python-exit-code 1 --python blender_dump.py -- <file> <out.json>

It knows nothing about what should have arrived. World values in Blender's own axes, metres.
"""
import json
import math
import sys

import bpy

args = sys.argv[sys.argv.index("--") + 1:]
source, out, again = args[0], args[1], args[2] if len(args) > 2 else None
kind = source.rsplit(".", 1)[-1].lower()
bpy.ops.wm.read_factory_settings(use_empty=True)
if kind == "glb":
    result = bpy.ops.import_scene.gltf(filepath=source)
elif kind in ("usda", "usd"):
    result = bpy.ops.wm.usd_import(filepath=source)
elif kind == "dxf":
    import addon_utils
    addon_utils.enable("io_import_dxf")
    result = bpy.ops.import_scene.dxf(filepath=source)
else:
    raise SystemExit(f"no importer for {kind}")
if result != {"FINISHED"}:
    raise SystemExit(f"import failed: {result}")
scene = bpy.context.scene
scene.frame_set(0)
bpy.context.view_layer.update()


def turn(m):
    """The rotation of a world matrix, without scale."""
    cols = [m.col[c].to_3d().normalized() for c in range(3)]
    return [[cols[c][r] for c in range(3)] for r in range(3)]


def textures(material):
    if not material.use_nodes or not material.node_tree:
        return []
    found = [n.image for n in material.node_tree.nodes if n.type == "TEX_IMAGE" and n.image]
    return sorted({(i.filepath or i.name).replace("\\", "/").rsplit("/", 1)[-1] for i in found})


def custom(o):
    return {k: str(o[k]) for k in o.keys() if isinstance(o[k], (str, int, float))}


def keys(o):
    action = o.animation_data.action if o.animation_data else None
    if not action:
        return None
    if hasattr(action, "layers"):
        curves = [c for layer in action.layers for strip in layer.strips for bag in strip.channelbags for c in bag.fcurves]
    else:
        curves = list(action.fcurves)
    times = sorted({k.co[0] for c in curves if c.data_path == "location" for k in c.keyframe_points})
    if not times:
        return None
    rate, start, rows = scene.render.fps / scene.render.fps_base, scene.frame_current, []
    for t in times:
        scene.frame_set(int(math.floor(t)), subframe=t - math.floor(t))
        rows.append(list(o.matrix_world.translation))
    scene.frame_set(start)
    return {"frames": times, "seconds": [t / rate for t in times], "positions": rows}


def constraint_keys(o):
    """USD movement stays in the file and is read through a cache, so it has no key frames. Every frame is looked at."""
    if not any(c.type == "TRANSFORM_CACHE" for c in o.constraints):
        return None
    rate, start, rows, frames = scene.render.fps / scene.render.fps_base, scene.frame_current, [], list(range(scene.frame_start, scene.frame_end + 1))
    for t in frames:
        scene.frame_set(t)
        rows.append(list(o.matrix_world.translation))
    scene.frame_set(start)
    return {"frames": frames, "seconds": [t / rate for t in frames], "positions": rows}


objects = []
for o in sorted(bpy.data.objects, key=lambda x: x.name):
    row = {"name": o.name, "type": o.type, "parent": o.parent.name if o.parent else None, "custom": custom(o), "position": list(o.matrix_world.translation), "turn": turn(o.matrix_world)}
    moved = keys(o) or constraint_keys(o)
    if moved:
        row["motion"] = moved
    if o.type == "MESH":
        row["points"] = sorted({tuple(round(x, 9) for x in o.matrix_world @ v.co) for v in o.data.vertices})
        row["layers"] = sorted({c.name for c in o.users_collection})
        row["materials"] = [{"name": s.material.name, "textures": textures(s.material)} for s in o.material_slots if s.material]
    if o.type == "CAMERA":
        row["camera"] = {"focalMm": o.data.lens, "gateWidthMm": o.data.sensor_width, "gateHeightMm": o.data.sensor_height, "fit": o.data.sensor_fit}
    if o.type == "LIGHT":
        row["light"] = {"type": o.data.type.lower(), "coneDeg": math.degrees(o.data.spot_size) if o.data.type == "SPOT" else None}
    objects.append(row)

missing = sorted({(i.filepath or i.name).replace("\\", "/").rsplit("/", 1)[-1] for i in bpy.data.images if i.source == "FILE" and not i.packed_file and not i.has_data and not len(i.pixels)})
if again:
    if kind == "glb":
        bpy.ops.export_scene.gltf(filepath=again, export_extras=True, export_cameras=True, export_lights=True, export_yup=True, export_format="GLB")
    elif kind in ("usda", "usd"):
        bpy.ops.wm.usd_export(filepath=again, export_animation=True)
with open(out, "w") as fh:
    json.dump({
        "tool": "Blender", "version": bpy.app.version_string.split()[0], "build": bpy.app.build_hash.decode(), "options": "importer defaults", "plugins": {},
        "unitScale": scene.unit_settings.scale_length, "fps": scene.render.fps / scene.render.fps_base, "frames": [scene.frame_start, scene.frame_end],
        "images": sorted({(i.filepath or i.name).replace("\\", "/").rsplit("/", 1)[-1] for i in bpy.data.images if i.source == "FILE"}), "missingImages": missing, "objects": objects,
    }, fh, indent=1)
