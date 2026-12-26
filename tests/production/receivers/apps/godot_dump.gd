# Runs inside Godot 4, after `godot --headless --path <project> --import`:
#   godot --headless --path <project> -s godot_dump.gd -- <out.json> res://scene.glb
# It writes down every node with its place in the scene. It knows nothing about what should have arrived.
extends SceneTree

func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	var packed = load(args[1])
	var info := Engine.get_version_info()
	var out := {"tool": "Godot", "version": "%d.%d.%d" % [info.major, info.minor, info.patch], "build": info.hash, "options": "importer defaults", "plugins": {}, "loaded": packed != null, "objects": []}
	if packed != null:
		var scene: Node = packed.instantiate()
		for n in scene.find_children("*", "", true, false):
			out.objects.append(_row(n, scene))
		scene.free()
	var f := FileAccess.open(args[0], FileAccess.WRITE)
	f.store_string(JSON.stringify(out, " ", true, true))
	f.close()
	quit()

func _list(v: Vector3) -> Array:
	return [v.x, v.y, v.z]

func _to_scene(n: Node, scene: Node) -> Transform3D:
	var t := Transform3D.IDENTITY
	while n != scene and n is Node3D:
		t = (n as Node3D).transform * t
		n = n.get_parent()
	return t

func _row(n: Node, scene: Node) -> Dictionary:
	var row := {"name": str(n.name), "type": n.get_class(), "parent": str(n.get_parent().name), "custom": n.get_meta("extras") if n.has_meta("extras") else {}}
	if n is Node3D:
		var t := _to_scene(n, scene)
		var b := t.basis.orthonormalized()
		row["position"] = _list(t.origin)
		row["turn"] = [[b.x.x, b.y.x, b.z.x], [b.x.y, b.y.y, b.z.y], [b.x.z, b.y.z, b.z.z]]
		if n is MeshInstance3D and n.mesh != null:
			var points := {}
			var materials := []
			for s in n.mesh.get_surface_count():
				for p in n.mesh.surface_get_arrays(s)[Mesh.ARRAY_VERTEX]:
					points[t * p] = true
				var m: Material = n.mesh.surface_get_material(s)
				if m != null:
					var picture = m.albedo_texture if m is BaseMaterial3D else null
					materials.append({"name": m.resource_name, "textures": [picture.resource_path.get_file()] if picture != null else []})
			row["points"] = points.keys().map(_list)
			row["materials"] = materials
		if n is Camera3D:
			row["camera"] = {"fovDeg": n.fov, "keep": n.keep_aspect}
	if n is AnimationPlayer:
		row["tracks"] = []
		for name in n.get_animation_list():
			var a: Animation = n.get_animation(name)
			for k in a.get_track_count():
				if a.track_get_type(k) == Animation.TYPE_POSITION_3D:
					var keys := []
					for i in a.track_get_key_count(k):
						keys.append({"seconds": a.track_get_key_time(k, i), "position": _list(a.track_get_key_value(k, i))})
					row["tracks"].append({"node": str(a.track_get_path(k)), "keys": keys})
	return row
