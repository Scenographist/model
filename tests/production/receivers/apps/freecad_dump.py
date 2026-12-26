"""Runs inside FreeCADCmd: opens one STEP file with the default preferences and writes down what is in the document.

    FC_IN=<file.step> FC_OUT=<out.json> [FC_AGAIN=<file.step to export>] freecadcmd freecad_dump.py

FreeCADCmd takes no script arguments and ends with 0 even after an error, so the last key says whether it finished.
Millimetres are turned into metres, because every readback is in metres.
"""
import json
import os

import FreeCAD
import Import
import Part

doc = FreeCAD.newDocument("receiver")
Import.insert(os.environ["FC_IN"], doc.Name)
doc.recompute()
objects, solids = [], []
for o in doc.Objects:
    shape = getattr(o, "Shape", None)
    if o.TypeId != "Part::Feature" or shape is None:
        continue
    at = o.getGlobalPlacement() if hasattr(o, "getGlobalPlacement") else o.Placement
    parent = o.getParentGeoFeatureGroup()
    world = shape.copy()
    world.Placement = at
    m = at.Matrix
    objects.append({
        "name": o.Label, "type": o.TypeId, "parent": parent.Label if parent else None, "solids": len(shape.Solids), "valid": shape.isValid(), "faces": len(shape.Faces),
        "volumeM3": world.Volume / 1e9, "points": sorted([v.X / 1000, v.Y / 1000, v.Z / 1000] for v in world.Vertexes),
        "turn": [[m.A11, m.A12, m.A13], [m.A21, m.A22, m.A23], [m.A31, m.A32, m.A33]],
    })
    solids.append(o)
if os.environ.get("FC_AGAIN"):
    Import.export([o for o in doc.Objects if o.TypeId == "App::Part" and not o.getParentGeoFeatureGroup()] or solids, os.environ["FC_AGAIN"])
v = FreeCAD.Version()
with open(os.environ["FC_OUT"], "w") as fh:
    json.dump({"tool": "FreeCAD", "version": ".".join(v[:3]), "build": f"OCCT {Part.OCC_VERSION}", "revision": v[3], "options": "default preferences", "plugins": {}, "objects": objects, "complete": True}, fh, indent=1)
