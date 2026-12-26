"""Opens the IFC and USD fixtures with two independent parsers. Neither is a receiving application.

    python -I parsers.py <folder with good/ and bad/> <out.json>
"""
import json
import sys

import ifcopenshell
import ifcopenshell.geom
import ifcopenshell.util.shape
from pxr import Usd, UsdGeom, UsdShade

folder, out = sys.argv[1], sys.argv[2]
settings = ifcopenshell.geom.settings()
rows = []
for kind in ("good", "bad"):
    f = ifcopenshell.open(f"{folder}/{kind}/wall.ifc")
    rows.append({"tool": "IfcOpenShell", "version": ifcopenshell.version, "input": f"{kind}/wall.ifc", "schema": f.schema, "voids": [[r.RelatingBuildingElement.GlobalId, r.RelatedOpeningElement.GlobalId] for r in f.by_type("IfcRelVoidsElement")],
                 "volumesM3": {e.is_a(): round(ifcopenshell.util.shape.get_volume(ifcopenshell.geom.create_shape(settings, e).geometry), 9) for e in f.by_type("IfcElement")}})
    s = Usd.Stage.Open(f"{folder}/{kind}/root.usda")
    cam = s.GetPrimAtPath("/Scene/cam")
    rows.append({"tool": "OpenUSD", "version": ".".join(str(x) for x in Usd.GetVersion()), "input": f"{kind}/root.usda", "metersPerUnit": UsdGeom.GetStageMetersPerUnit(s), "ids": {str(p.GetPath()): p.GetAttribute("scenographist:id").Get() for p in s.Traverse() if p.HasAttribute("scenographist:id")},
                 "wallMaterial": str(UsdShade.MaterialBindingAPI(s.GetPrimAtPath("/Scene/Group/wall")).ComputeBoundMaterial()[0].GetPath()), "cameraKeys": cam.GetAttribute("xformOp:translate").GetTimeSamples()})
with open(out, "w") as fh:
    json.dump(rows, fh, indent=1)
