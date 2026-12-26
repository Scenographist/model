"""Runs inside Blender with the BlenderDMX extension: imports one MVR with the options of its import dialog and writes down the rig.

    BLENDER_USER_RESOURCES=<empty folder> python -I dmx_dump.py -- install <extension.zip>
    BLENDER_USER_RESOURCES=<that folder>  python -I dmx_dump.py -- <rig.mvr> <out.json>

No DMX, Art-Net or other output is switched on. The import dialog drives the same steps from a timer.
"""
import json
import os
import pathlib
import sys

import bpy
import addon_utils

args = sys.argv[sys.argv.index("--") + 1:]
NAME = "bl_ext.user_default.open_stage_blender_dmx"
if args[0] == "install":
    if bpy.ops.extensions.package_install_files(filepath=args[1], repo="user_default", enable_on_install=True) != {"FINISHED"}:
        raise SystemExit("the extension was not installed")
    bpy.ops.wm.save_userpref()
    raise SystemExit(0)
if not addon_utils.check(NAME)[1]:
    addon_utils.enable(NAME, default_set=True)
version = next(m.bl_info["version"] for m in addon_utils.modules() if m.__name__ == NAME)
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o)
dmx = bpy.context.scene.dmx
if not dmx.collection:
    dmx.new()
# With a window, a timer copies the extension's own profiles to the user folder after a second. Without one nobody does.
sys.modules[NAME + ".blender_utils"].copy_blender_profiles()
for _ in dmx.addMVR_steps(args[0], import_focus_points=True, import_fixtures=True, import_trusses=True, import_scene_objects=True, import_supports=True, import_projectors=True, import_video_screens=True, use_high_mesh=False):
    pass
bpy.context.view_layer.update()


def turn(m):
    cols = [m.col[c].to_3d().normalized() for c in range(3)]
    return [[cols[c][r] for c in range(3)] for r in range(3)]


fixtures = []
for f in dmx.fixtures:
    parts = {o.name: o.object for o in f.objects if o.object is not None}
    root, target = parts.get("Root"), parts.get("Target")
    fixtures.append({
        "id": f.uuid, "name": getattr(f, "user_fixture_name", None) or f.name, "profile": f.profile, "mode": f.mode, "channels": len(f.channels), "parent": root.parent.name if root and root.parent else None,
        "position": list(root.matrix_world.translation) if root else None, "turn": turn(root.matrix_world) if root else None, "aimed": any(c.type == "TRACK_TO" for p in parts.values() for c in p.constraints),
        # Every fixture gets a target. Only its id says whether it is a focus point of the file.
        "target": {"id": str(target.get("Target ID")), "position": list(target.matrix_world.translation)} if target is not None else None,
        "breaks": [{"break": b.dmx_break, "universe": b.universe, "address": b.address, "channels": getattr(b, "channels_count", None)} for b in f.dmx_breaks],
    })


def definition(file):
    """What the application's own copy of a fixture type says, read with the library that the application uses."""
    import hashlib
    import zipfile
    import pygdtf
    path = next(iter(sorted(pathlib.Path(os.environ["BLENDER_USER_RESOURCES"]).rglob(file))), None)
    if path is None:
        return None
    kind = pygdtf.FixtureType(str(path))

    def names(shapes):
        return [n for g in shapes for n in [g.name, *names(getattr(g, "geometries", []))]]
    return {
        "digest": hashlib.sha256(zipfile.ZipFile(path).read("description.xml")).hexdigest(), "name": kind.name, "id": str(kind.fixture_type_id), "geometries": names(kind.geometries),
        "modes": [{"name": m.name, "footprint": m.dmx_channels_count, "geometries": sorted({c.geometry for c in m.dmx_channels} | {m.geometry})} for m in kind.dmx_modes],
    }


kinds = {f["profile"]: definition(f["profile"]) for f in fixtures if f["profile"]}
with open(args[1], "w") as fh:
    json.dump({"tool": "BlenderDMX", "version": ".".join(map(str, version)), "build": None, "options": "import dialog defaults", "plugins": {"Blender": f"{bpy.app.version_string}+{bpy.app.build_hash.decode()}"}, "fixtures": fixtures, "definitions": kinds, "groups": [g.name for g in dmx.groups]}, fh, indent=1)
