//! Files written here byte by byte, with answers worked out by hand.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_interop::glb::*;
use sceno_types::*;
use serde_json::{Value, json};

/// Read as 32 bits it is 0.
const WRAPS: u64 = 1 << 32;
/// A unit cube around 0 with its faces outward: corner i has x, y and z from the bits of i.
const CUBE: [[u16; 3]; 12] = [
    [0, 4, 6],
    [0, 6, 2],
    [1, 3, 7],
    [1, 7, 5],
    [0, 1, 5],
    [0, 5, 4],
    [2, 6, 7],
    [2, 7, 3],
    [0, 2, 3],
    [0, 3, 1],
    [4, 5, 7],
    [4, 7, 6],
];
fn data() -> Vec<u8> {
    let mut b = vec![];
    for i in 0..8u8 {
        (0..3).for_each(|k| b.extend((f32::from(i >> k & 1) - 0.5).to_le_bytes()));
    }
    CUBE.iter().flatten().for_each(|i| b.extend(i.to_le_bytes()));
    for t in [0f32, 1.0, 0.0, 0.0, 0.0, 2.0, 0.0, 0.0] {
        b.extend(t.to_le_bytes());
    }
    b
}
/// A turned table of 2 × 1 × 4 m on a group that is 10 m along x, a camera, and a spot.
fn scene() -> Value {
    json!({
        "asset": { "version": "2.0", "generator": "by hand" }, "scene": 0, "scenes": [{ "nodes": [0, 3] }],
        "extensionsUsed": ["KHR_lights_punctual"], "extensions": { "KHR_lights_punctual": { "lights": [{ "type": "spot", "spot": { "outerConeAngle": 0.3 } }] } },
        "nodes": [
            { "name": "group", "translation": [10.1, 0, 0], "children": [1, 2] },
            // A quarter turn about y: x goes to -z.
            { "name": "table", "mesh": 0, "translation": [0, 0.5, 1], "rotation": [0, std::f64::consts::FRAC_1_SQRT_2, 0, std::f64::consts::FRAC_1_SQRT_2], "scale": [2, 1, 4], "extras": { "id": "table-1", "savedAt": 1_760_000_000_000u64 } },
            { "name": "eye", "camera": 0 },
            { "name": "lamp", "extensions": { "KHR_lights_punctual": { "light": 0 } } },
            { "name": "spare", "mesh": 0 },
        ],
        "cameras": [{ "type": "perspective", "perspective": { "yfov": 0.7, "aspectRatio": 1.5, "znear": 0.1 } }],
        "meshes": [{ "name": "box", "primitives": [{ "attributes": { "POSITION": 0 }, "indices": 1, "material": 0 }] }],
        "materials": [{ "name": "oak", "pbrMetallicRoughness": { "baseColorTexture": { "index": 0 } } }], "textures": [{ "source": 0 }], "images": [{ "uri": "oak.png" }],
        "animations": [{ "samplers": [{ "input": 2, "output": 3 }], "channels": [{ "sampler": 0, "target": { "node": 1, "path": "translation" } }] }],
        "accessors": [
            { "bufferView": 0, "componentType": 5126, "count": 8, "type": "VEC3", "min": [-0.5, -0.5, -0.5], "max": [0.5, 0.5, 0.5] },
            { "bufferView": 1, "componentType": 5123, "count": 36, "type": "SCALAR" },
            { "bufferView": 2, "componentType": 5126, "count": 2, "type": "SCALAR", "min": [0], "max": [1] },
            { "bufferView": 2, "byteOffset": 8, "componentType": 5126, "count": 2, "type": "VEC3" },
        ],
        "bufferViews": [{ "buffer": 0, "byteLength": 96 }, { "buffer": 0, "byteOffset": 96, "byteLength": 72 }, { "buffer": 0, "byteOffset": 168, "byteLength": 32 }],
        "buffers": [{ "byteLength": 200 }],
    })
}
fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], body: &[u8], fill: u8) {
    out.extend((body.len().next_multiple_of(4) as u32).to_le_bytes());
    out.extend(kind);
    out.extend(body);
    out.resize(out.len().next_multiple_of(4), fill);
}
fn file(json: &str, data: &[u8]) -> Vec<u8> {
    let mut out = b"glTF\x02\0\0\0\0\0\0\0".to_vec();
    chunk(&mut out, b"JSON", json.as_bytes(), b' ');
    chunk(&mut out, b"BIN\0", data, 0);
    let n = out.len() as u32;
    out[8..12].copy_from_slice(&n.to_le_bytes());
    out
}
fn go(bytes: &[u8], look: Look) -> Result<Glb> {
    read(bytes, look, &Limits::MAX, &mut Work::steps(50_000_000))
}
fn with(edit: impl FnOnce(&mut Value)) -> Result<Glb> {
    let mut j = scene();
    edit(&mut j);
    go(&file(&j.to_string(), &data()), Look::Solid)
}
#[track_caller]
fn refused(code: Code, says: &str, edit: impl FnOnce(&mut Value)) {
    let e = with(edit).unwrap_err();
    assert!(e.code == code && e.detail.contains(says), "{e}");
}

#[test]
fn a_file_becomes_places_in_metres() {
    let g = with(|_| {}).unwrap();
    assert_eq!((g.problems.len(), g.unread.len(), g.generator.as_deref()), (0, 0, Some("by hand")));
    let table = &g.nodes[1];
    assert_eq!((table.id.as_deref(), table.parent, table.name.as_deref()), (Some("table-1"), Some(0), Some("table")));
    // 10.1 stays the f64 of the file. As f32 it would be 0.4 micrometres away.
    assert_eq!(table.world.origin, [10.1, 0.5, 1.0]);
    // The corner at +x, +y, +z: 1 m along x becomes -z, and 2 m along z becomes x.
    let p = table.world.point(&g.positions[7]);
    [12.1, 1.0, 0.0].iter().zip(p).for_each(|(a, b)| assert!((a - b).abs() < 1e-12, "{p:?}"));
    let axes = table.axes.unwrap();
    assert!((axes[0][2] - 1.0).abs() < 1e-12 && (axes[2][0] + 1.0).abs() < 1e-12);
    assert_eq!(g.nodes.iter().map(|n| n.in_scene).collect::<Vec<_>>(), [true, true, true, true, false]);
    assert_eq!(g.cameras, [Camera::Perspective { yfov: 0.7, aspect: Some(1.5), near: 0.1, far: None }]);
    assert_eq!(
        g.lights,
        [Light {
            name: None,
            kind: "spot",
            color: [1.0; 3],
            intensity: 1.0,
            range: None,
            inner_cone: Some(0.0),
            outer_cone: Some(0.3)
        }]
    );
    assert_eq!((g.nodes[3].light, g.nodes[2].camera, table.mesh), (Some(0), Some(0), Some(0)));
    assert_eq!(
        g.motions,
        [Motion {
            node: 1,
            times: vec![0.0, 1.0],
            positions: vec![[0.0; 3], [2.0, 0.0, 0.0]],
            interpolation: "LINEAR"
        }]
    );
    assert_eq!((g.materials[0].images.as_slice(), g.images[0].uri.as_deref()), ([0].as_slice(), Some("oak.png")));
    assert_eq!(g.triangles, CUBE.map(|t| t.map(u32::from)));
    let s = g.meshes[0].surface.unwrap();
    assert!(s.topology.watertight && s.topology.genus == Some(0) && s.topology.euler_characteristic == 2);
    assert_eq!(s.solid.unwrap().unwrap()[0], 1.0);
    assert_eq!(g, with(|_| {}).unwrap());
}

#[test]
fn a_cube_that_is_split_at_its_edges_is_still_closed() {
    // 36 corners of their own, as exporters write them when every face has its own normal.
    let mut b = vec![];
    CUBE.iter()
        .flatten()
        .for_each(|i| (0..3).for_each(|k| b.extend((f32::from((i >> k & 1) as u8) - 0.5).to_le_bytes())));
    let mut j = scene();
    j["buffers"][0]["byteLength"] = json!(432);
    j["bufferViews"][0]["byteLength"] = json!(432);
    j["accessors"][0]["count"] = json!(36);
    j["animations"] = json!([]);
    j["meshes"][0]["primitives"][0].as_object_mut().unwrap().remove("indices");
    let g = go(&file(&j.to_string(), &b), Look::Solid).unwrap();
    let s = g.meshes[0].surface.unwrap();
    assert_eq!((s.topology.vertices, s.topology.faces, s.topology.watertight), (8, 12, true));
    assert_eq!(s.solid.unwrap().unwrap()[0], 1.0);
    // One face less is open, and has no volume.
    j["accessors"][0]["count"] = json!(33);
    let g = go(&file(&j.to_string(), &b), Look::Solid).unwrap();
    assert_eq!(g.meshes[0].surface.unwrap().solid, Some(Err("open")));
    j["accessors"][0]["count"] = json!(35);
    assert!(go(&file(&j.to_string(), &b), Look::Nothing).unwrap_err().detail.contains("35 corners"));
}

#[test]
fn a_matrix_is_read_by_columns() {
    // A quarter turn about z with a scale of 3 along x, and 5 m along y.
    let turned = |m: Value| with(|j| j["nodes"][0] = json!({ "matrix": m, "children": [1, 2] }));
    let g = turned(json!([0, 3, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 5, 0, 1])).unwrap();
    assert_eq!(g.nodes[0].world.point(&[1.0, 0.0, 0.0]), [0.0, 8.0, 0.0]);
    assert_eq!(g.nodes[0].axes.unwrap(), [[0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]]);
    // A mirror and a shear have places, and no turn.
    for m in [
        json!([-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
        json!([1, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    ] {
        let g = turned(m).unwrap();
        assert!(g.nodes[1].axes.is_none() && g.unread.iter().any(|u| u.contains("sheared or mirrored")));
    }
    assert_eq!(turned(json!([1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])).unwrap_err().code, Code::MalformedInput);
    refused(Code::MalformedInput, "has a matrix and", |j| {
        j["nodes"][0]["matrix"] = json!([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
    });
}

#[test]
fn damaged_containers_are_refused() {
    let good = file(&scene().to_string(), &data());
    for n in 0..good.len() {
        assert!(go(&good[..n], Look::Nothing).is_err(), "cut at {n}");
    }
    let patch = |at: usize, x: u32| {
        let mut b = good.clone();
        b[at..at + 4].copy_from_slice(&x.to_le_bytes());
        go(&b, Look::Nothing).unwrap_err()
    };
    assert_eq!(patch(4, 1).code, Code::UnsupportedVersion);
    // A stated length of less than the header makes `gltf` 1.4.1 count below zero.
    for (at, x) in [(0, 0), (8, 0), (8, 11), (8, u32::MAX), (12, u32::MAX), (12, 0), (16, 0)] {
        assert_eq!(patch(at, x).code, Code::MalformedInput, "{at} {x}");
    }
    let mut more = good.clone();
    chunk(&mut more, b"BIN\0", &[0; 4], 0);
    let n = more.len() as u32;
    more[8..12].copy_from_slice(&n.to_le_bytes());
    assert!(go(&more, Look::Nothing).unwrap_err().detail.contains("twice"));
    let at = more.len() - 8;
    more[at..at + 4].copy_from_slice(b"XYZ1");
    assert_eq!(go(&more, Look::Nothing).unwrap().unread, ["chunks of other kinds"]);
    let long = file(&scene().to_string(), &[data(), vec![0; 8]].concat());
    assert_eq!(go(&long, Look::Nothing).unwrap().problems.len(), 1);
}

#[test]
fn references_to_nothing_are_refused() {
    // `gltf-json` 1.4.1 reads each of these as a 32-bit number, so 2^32 would mean 0.
    for wrong in [99, WRAPS, WRAPS + 1] {
        for at in [
            "/nodes/1/mesh",
            "/nodes/2/camera",
            "/nodes/0/children/0",
            "/nodes/3/extensions/KHR_lights_punctual/light",
            "/scenes/0/nodes/0",
            "/scene",
            "/meshes/0/primitives/0/attributes/POSITION",
            "/meshes/0/primitives/0/indices",
            "/meshes/0/primitives/0/material",
            "/materials/0/pbrMetallicRoughness/baseColorTexture/index",
            "/textures/0/source",
            "/accessors/0/bufferView",
            "/bufferViews/0/buffer",
            "/animations/0/channels/0/sampler",
            "/animations/0/channels/0/target/node",
            "/animations/0/samplers/0/input",
            "/animations/0/samplers/0/output",
        ] {
            let e = with(|j| *j.pointer_mut(at).unwrap() = json!(wrong)).expect_err(at);
            assert_eq!(e.code, Code::MalformedInput, "{at} {wrong}: {e}");
        }
    }
    refused(Code::MalformedInput, "two parents", |j| j["nodes"][3]["children"] = json!([1]));
    refused(Code::MalformedInput, "loop", |j| j["nodes"][4]["children"] = json!([4]));
    refused(Code::MalformedInput, "without places", |j| j["meshes"][0]["primitives"][0]["attributes"] = json!({}));
    // A date in extras is no reference, also when a key follows it.
    assert!(with(|j| j["nodes"][1]["extras"] = json!({ "a": [{ "b": WRAPS }, WRAPS], "c": WRAPS })).is_ok());
    refused(Code::MalformedInput, "32 bits", |j| {
        j["nodes"][1]["extras"] = json!({ "a": [{ "b": WRAPS }] });
        j["nodes"][1]["mesh"] = json!(WRAPS);
    });
    // The key comes after `extras`, whose value has no brackets.
    let text = scene().to_string().replace(r#""name":"spare""#, &format!(r#""extras":{WRAPS},"camera":{WRAPS}"#));
    assert!(go(&file(&text, &data()), Look::Nothing).unwrap_err().detail.contains("32 bits"));
}

#[test]
fn sizes_are_checked_before_memory_is_asked_for() {
    for (at, x) in [
        ("/accessors/0/count", json!(4_000_000_000u32)),
        ("/accessors/0/count", json!(9)),
        ("/accessors/1/count", json!(39)),
        ("/accessors/0/byteOffset", json!(12)),
        ("/bufferViews/0/byteLength", json!(4_000_000_000u32)),
        ("/bufferViews/2/byteOffset", json!(172)),
        ("/buffers/0/byteLength", json!(204)),
    ] {
        assert!(
            with(|j| if let Some(p) = j.pointer_mut(at) {
                *p = x.clone()
            } else {
                j["accessors"][0]["byteOffset"] = x.clone()
            })
            .is_err(),
            "{at}"
        );
    }
    refused(Code::MalformedInput, "Invalid", |j| j["bufferViews"][0]["byteStride"] = json!(0));
    refused(Code::MalformedInput, "a step of", |j| j["bufferViews"][0]["byteStride"] = json!(8));
    refused(Code::MalformedInput, "whole number of triangles", |j| j["accessors"][1]["count"] = json!(35));
    refused(Code::MalformedInput, "empty", |j| j["accessors"][1]["count"] = json!(0));
    // A small file that names the same data over and over.
    let limits = Limits { vertices: 50, ..Limits::MAX };
    let mut j = scene();
    for i in 0..10 {
        let a = j["accessors"][0].clone();
        j["accessors"].as_array_mut().unwrap().push(a);
        let p = json!({ "attributes": { "POSITION": 4 + i } , "mode": 0 });
        j["meshes"][0]["primitives"].as_array_mut().unwrap().push(p);
    }
    let bytes = file(&j.to_string(), &data());
    assert!(go(&bytes, Look::Solid).is_ok());
    assert_eq!(read(&bytes, Look::Solid, &limits, &mut Work::unbounded()).unwrap_err().code, Code::LimitExceeded);
    // The same accessor again costs nothing, and a mesh out of it costs what it is.
    let mut j = scene();
    let p = j["meshes"][0]["primitives"][0].clone();
    j["meshes"][0]["primitives"] = json!(vec![p; 1000]);
    let bytes = file(&j.to_string(), &data());
    assert_eq!(read(&bytes, Look::Nothing, &limits, &mut Work::unbounded()).unwrap().positions.len(), 8);
    let few = Limits { triangles: 100, ..Limits::MAX };
    // Refused before its triangles are copied, and not after.
    assert!(read(&bytes, Look::Topology, &few, &mut Work::unbounded()).unwrap_err().detail.contains("in one mesh"));
    // Records and values, nesting, objects, bytes, work, and the switch.
    for (text, code) in [
        (format!("{{\"nodes\":[{}{{}}]}}", "{},".repeat(500_000)), Code::LimitExceeded),
        (format!("[{}0]", "0,".repeat(4_000_001)), Code::LimitExceeded),
        ("[".repeat(100_000), Code::MalformedInput),
    ] {
        assert_eq!(go(&file(&text, &[]), Look::Nothing).unwrap_err().code, code);
    }
    let bytes = file(&scene().to_string(), &data());
    for limits in [Limits { objects: 4, ..Limits::MAX }, Limits { bytes: 100, ..Limits::MAX }] {
        assert_eq!(read(&bytes, Look::Nothing, &limits, &mut Work::unbounded()).unwrap_err().code, Code::LimitExceeded);
    }
    assert_eq!(read(&bytes, Look::Solid, &Limits::MAX, &mut Work::steps(300)).unwrap_err().code, Code::WorkBudget);
    let cancel = Cancel::default();
    cancel.cancel();
    assert_eq!(
        read(&bytes, Look::Solid, &Limits::MAX, &mut Work::new(u64::MAX, cancel)).unwrap_err().code,
        Code::Cancelled
    );
}

#[test]
fn what_is_not_read_is_refused_or_named() {
    for x in ["KHR_draco_mesh_compression", "KHR_mesh_quantization", "EXT_meshopt_compression"] {
        refused(Code::Unsupported, x, |j| j["extensionsRequired"] = json!([x]));
    }
    assert!(with(|j| j["extensionsRequired"] = json!(["KHR_lights_punctual"])).is_ok());
    refused(
        Code::Unsupported,
        "sparse",
        |j| j["accessors"][0]["sparse"] = json!({ "count": 1, "indices": { "bufferView": 1, "byteOffset": 0, "componentType": 5123 }, "values": { "bufferView": 0, "byteOffset": 0 } }),
    );
    refused(Code::Unsupported, "none is opened", |j| j["buffers"][0]["uri"] = json!("../../etc/passwd"));
    refused(Code::Unsupported, "32-bit floats", |j| j["accessors"][0]["componentType"] = json!(5122));
    refused(Code::MalformedInput, "type that glTF does not allow", |j| {
        j["accessors"][1]["componentType"] = json!(5126)
    });
    refused(Code::UnsupportedVersion, "1.0", |j| j["asset"]["version"] = json!("1.0"));
    refused(Code::UnsupportedVersion, "", |j| j["asset"]["minVersion"] = json!("2.1"));
    refused(Code::Unsupported, "flattened", |j| j["nodes"][1]["scale"] = json!([1, 0, 1]));
    refused(Code::MalformedInput, "length", |j| j["nodes"][1]["rotation"] = json!([0, 1, 0, 1]));
    refused(Code::MalformedInput, "number of keys", |j| j["accessors"][2]["count"] = json!(1));
    let g = with(|j| {
        j["extensionsUsed"] = json!(["KHR_materials_clearcoat"]);
        j["skins"] = json!([{ "joints": [0] }]);
        j["meshes"][0]["primitives"][0]["mode"] = json!(5);
        j["meshes"][0]["primitives"][0]["attributes"]["NORMAL"] = json!(0);
        j["cameras"][0] =
            json!({ "type": "orthographic", "orthographic": { "xmag": 1, "ymag": 1, "zfar": 9, "znear": 0 } });
        j["animations"][0]["channels"][0]["target"]["path"] = json!("rotation");
        j["materials"][0]["emissiveTexture"] = json!({ "index": 0 });
    })
    .unwrap();
    assert!(g.meshes[0].surface.is_none() && g.triangles.is_empty() && g.motions.is_empty());
    for part in ["clearcoat", "skins", "strips", "normals", "orthographic", "rotation keys", "emissive"] {
        assert!(g.unread.iter().any(|u| u.contains(part)), "{part}: {:?}", g.unread);
    }
}

#[test]
fn millimetres_and_wrong_bounds_show() {
    // glTF is metres. A room of 12 m written in millimetres is 12 km wide.
    refused(Code::OutOfBounds, "node 1", |j| j["nodes"][1]["scale"] = json!([24_000, 1000, 1000]));
    refused(Code::OutOfBounds, "node 0", |j| j["nodes"][0]["translation"] = json!([10_001, 0, 0]));
    let g = with(|j| j["accessors"][0]["max"] = json!([500, 500, 500])).unwrap();
    assert_eq!(g.problems, ["accessor 0 states other bounds than its points have"]);
    let mut b = data();
    b[0..4].copy_from_slice(&f32::NAN.to_le_bytes());
    assert_eq!(go(&file(&scene().to_string(), &b), Look::Nothing).unwrap_err().code, Code::NonFinite);
}

#[test]
fn names_of_other_files_are_never_opened() {
    let g = with(|j| j["images"] = json!([{ "uri": "../../../etc/passwd" }, { "uri": "data:image/png;base64,AAAA" }]))
        .unwrap();
    assert_eq!(g.images.iter().map(|i| i.uri.as_deref()).collect::<Vec<_>>(), [Some("../../../etc/passwd"), None]);
    for good in ["oak.png", "textures/oak 1.png", "é.png"] {
        assert!(stays_beside(good), "{good}");
    }
    for bad in [
        "",
        "/etc/passwd",
        "../oak.png",
        "a/../../b",
        "a//b",
        "./a",
        "C:\\a",
        "a\\b",
        "http://x/a",
        "file:///a",
        "%2e%2e/a",
        "a\0",
        "a?b",
    ] {
        assert!(!stays_beside(bad), "{bad}");
    }
}

#[test]
fn a_long_chain_of_nodes_needs_no_deep_stack() {
    let n = 100_000;
    let g = with(|j| {
        j["nodes"] = (0..n)
            .map(|i| {
                if i + 1 < n {
                    json!({ "translation": [0, 0.0625, 0], "children": [i + 1] })
                } else {
                    json!({ "translation": [0, 0.0625, 0] })
                }
            })
            .collect();
        j["animations"] = json!([]);
        j["scenes"][0]["nodes"] = json!([0]);
    })
    .unwrap();
    assert_eq!(g.nodes[n - 1].world.origin, [0.0, 6250.0, 0.0]);
    assert!(g.nodes[n - 1].in_scene);
}

#[test]
fn random_damage_never_stops_the_reader() {
    let mut seed = 231u64;
    let mut next = |n: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % n as u64) as usize
    };
    let good = file(&scene().to_string(), &data());
    let json = 20..good.len() - data().len() - 8;
    let (mut read, mut not) = (0, 0);
    for i in 0..10_000 {
        let mut b = good.clone();
        for _ in 0..1 + next(3) {
            // Half of the damage puts a digit in the JSON, which keeps it readable.
            let at = if i % 2 == 0 { json.start + next(json.len()) } else { next(b.len()) };
            b[at] = if i % 2 == 0 && b[at].is_ascii_digit() {
                b'0' + next(10) as u8
            } else if i % 2 == 0 {
                b[at]
            } else {
                next(256) as u8
            };
        }
        *(if go(&b, Look::Solid).is_ok() { &mut read } else { &mut not }) += 1;
    }
    assert!(read > 500 && not > 500, "{read} read, {not} refused");
}

#[test]
fn small_rules_that_random_damage_seldom_meets() {
    // `extras` ends with its object: the next one is looked at again.
    let text = scene()
        .to_string()
        .replace(r#"{"mesh":0,"name":"spare"}"#, &format!(r#"{{"extras":{{"a":{WRAPS}}}}},{{"camera":{WRAPS}}}"#));
    assert!(text.contains(r#"}},{"camera":4294967296}"#));
    assert!(go(&file(&text, &data()), Look::Nothing).unwrap_err().detail.contains("32 bits"));

    // 0 and -0 are one place. Corner 0 of the cube goes to 0, and the split copy of it to -0.
    let corners: [[f32; 3]; 4] = [[0.0; 3], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    let mut b = vec![];
    for (f, t) in [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]].iter().enumerate() {
        t.iter()
            .flat_map(|i| corners[*i])
            .for_each(|x| b.extend((if f == 1 && x == 0.0 { -0.0f32 } else { x }).to_le_bytes()));
    }
    let mut j = scene();
    j["animations"] = json!([]);
    j["buffers"][0]["byteLength"] = json!(144);
    j["bufferViews"][0]["byteLength"] = json!(144);
    j["accessors"][0]["count"] = json!(12);
    j["meshes"][0]["primitives"][0].as_object_mut().unwrap().remove("indices");
    let s = go(&file(&j.to_string(), &b), Look::Solid).unwrap().meshes[0].surface.unwrap();
    assert!(s.topology.vertices == 4 && (s.solid.unwrap().unwrap()[0] - 1.0 / 6.0).abs() < 1e-15);

    // A cubic key is a tangent, the value and a tangent.
    let g = with(|j| {
        j["animations"][0]["samplers"][0]["interpolation"] = json!("CUBICSPLINE");
        j["accessors"][2]["count"] = json!(1);
        j["accessors"][3] =
            json!({ "bufferView": 0, "byteOffset": 0, "componentType": 5126, "count": 3, "type": "VEC3" });
    })
    .unwrap();
    assert_eq!(
        (g.motions[0].positions.as_slice(), g.unread.as_slice()),
        ([[0.5, -0.5, -0.5]].as_slice(), ["CUBICSPLINE between keys".to_owned()].as_slice())
    );
}

/// Each was a hang or a huge answer once, and the steps did not show it.
#[test]
fn small_files_do_not_take_long() {
    let start = std::time::Instant::now();
    // The library copies the bounds once for each part of a mesh that names them.
    refused(Code::MalformedInput, "do not have 3 numbers", |j| {
        j["accessors"][0]["min"] = json!(vec![0; 200_000]);
        let p = j["meshes"][0]["primitives"][0].clone();
        j["meshes"][0]["primitives"] = json!(vec![p; 8000]);
    });
    let names: Vec<String> = (0..100_000).map(|i| i.to_string()).collect();
    assert_eq!(with(|j| j["extensionsUsed"] = json!(names)).unwrap().unread.len(), 100_000);
    assert!(start.elapsed().as_secs() < 20, "{:?}", start.elapsed());
    // 30 movements of 40,000 keys out of the same bytes.
    let mut b = data();
    for i in 0..40_000u32 {
        b.extend((i as f32).to_le_bytes());
    }
    let mut j = scene();
    j["buffers"][0]["byteLength"] = json!(b.len());
    j["bufferViews"].as_array_mut().unwrap().push(json!({ "buffer": 0, "byteOffset": 200, "byteLength": 160_000 }));
    j["accessors"][2] = json!({ "bufferView": 3, "componentType": 5126, "count": 13_333, "type": "SCALAR", "min": [0], "max": [13_332] });
    j["accessors"][3] = json!({ "bufferView": 3, "componentType": 5126, "count": 13_333, "type": "VEC3" });
    let nodes = vec![json!({}); 80];
    let channels: Vec<Value> =
        (5..85).map(|n| json!({ "sampler": 0, "target": { "node": n, "path": "translation" } })).collect();
    j["nodes"].as_array_mut().unwrap().extend(nodes);
    j["animations"][0]["channels"] = json!(channels);
    // The keys go beyond 10 km.
    assert_eq!(go(&file(&j.to_string(), &b), Look::Nothing).unwrap_err().code, Code::OutOfBounds);
    j["nodes"].as_array_mut().unwrap().iter_mut().for_each(|n| n["scale"] = json!([0.1, 0.1, 0.1]));
    let small: Vec<u8> =
        b[..200].iter().copied().chain((0..40_000u32).flat_map(|i| (i as f32 / 8.0).to_le_bytes())).collect();
    j["accessors"][2]["max"] = json!([1666.5]);
    let e = go(&file(&j.to_string(), &small), Look::Nothing).unwrap_err();
    assert!(e.code == Code::LimitExceeded && e.detail.contains("keys of movement"), "{e}");
}

/// By hand from "Accessors" and "Meshes" of the specification of glTF 2.0.
#[test]
fn data_that_breaks_its_layout_is_refused() {
    refused(Code::MalformedInput, "has a step", |j| {
        j["bufferViews"][1]["byteStride"] = json!(4);
        j["accessors"][1]["count"] = json!(18);
    });
    refused(Code::MalformedInput, "has a step", |j| j["bufferViews"][2]["byteStride"] = json!(4));
    refused(Code::MalformedInput, "aligned", |j| j["bufferViews"][1]["byteOffset"] = json!(95));
    refused(Code::MalformedInput, "aligned", |j| {
        j["bufferViews"][1]["byteLength"] = json!(74);
        j["accessors"][1]["byteOffset"] = json!(1);
    });
    refused(Code::MalformedInput, "aligned", |j| {
        j["accessors"][0]["count"] = json!(7);
        j["bufferViews"][0]["byteStride"] = json!(13);
    });
    refused(Code::MalformedInput, "has a matrix", |j| {
        j["nodes"][1] = json!({ "matrix": [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })
    });
    // The index 255 of one byte is no vertex, also when there is one with that number.
    let mut b: Vec<u8> = (0..256 * 3).flat_map(|_| 0.5f32.to_le_bytes()).collect();
    for (index, good) in [(254u8, true), (255, false)] {
        b.truncate(3072);
        b.extend([0, 1, index, 0]);
        let j = json!({
            "asset": { "version": "2.0" }, "buffers": [{ "byteLength": 3076 }],
            "bufferViews": [{ "buffer": 0, "byteLength": 3072 }, { "buffer": 0, "byteOffset": 3072, "byteLength": 3 }],
            "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 256, "type": "VEC3", "min": [0.5, 0.5, 0.5], "max": [0.5, 0.5, 0.5] }, { "bufferView": 1, "componentType": 5121, "count": 3, "type": "SCALAR" }],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 }, "indices": 1 }] }],
        });
        assert_eq!(go(&file(&j.to_string(), &b), Look::Nothing).is_ok(), good, "{index}");
    }
}

#[test]
fn broken_rules_and_lost_things_are_named() {
    let says = |what: &str, edit: &dyn Fn(&mut Value)| {
        let g = with(edit).unwrap_or_else(|e| panic!("{what}: {e}"));
        assert!(g.problems.iter().any(|p| p.contains(what)), "{what}: {:?}", g.problems);
        g
    };
    says("other bounds", &|j| j["accessors"][2]["max"] = json!([2]));
    says("other bounds", &|j| j["accessors"][2].as_object_mut().unwrap().remove("min").map_or((), |_| ()));
    says("other bounds", &|j| j["accessors"][0]["max"] = json!([0.5, 0.5, 0.6]));
    says("normalized", &|j| j["accessors"][0]["normalized"] = json!(true));
    says("scene 0 names node 1", &|j| j["scenes"][0]["nodes"] = json!([0, 1]));
    says("scene 0 names node 3", &|j| j["scenes"][0]["nodes"] = json!([0, 3, 3]));
    says("another number of values", &|j| j["meshes"][0]["primitives"][0]["attributes"]["NORMAL"] = json!(3));
    says("picture 0", &|j| j["images"][0] = json!({ "name": "none" }));
    says("picture 0", &|j| {
        j["bufferViews"].as_array_mut().unwrap().push(json!({ "buffer": 0, "byteOffset": 190, "byteLength": 20 }));
        j["images"][0] = json!({ "bufferView": 3, "mimeType": "image/png" });
    });
    says("fade outside its edge", &|j| {
        j["extensions"]["KHR_lights_punctual"]["lights"][0]["spot"]["innerConeAngle"] = json!(0.3)
    });
    let deep = format!("{}1{}", "[".repeat(200), "]".repeat(200));
    let text = scene().to_string().replace(r#""id":"table-1""#, &format!(r#""id":"table-1","x":{deep}"#));
    assert_ne!(text, scene().to_string());
    let g = go(&file(&text, &data()), Look::Nothing).unwrap();
    assert!(g.nodes[1].id.is_none() && g.problems[0].contains("extras of node 1"));

    // An extension is found wherever it is, unless it is in `extras`.
    let g = says("does not list", &|j| j["nodes"][0]["extensions"] = json!({ "EXT_mesh_gpu_instancing": { "a": 1 } }));
    assert_eq!(g.unread, ["extension EXT_mesh_gpu_instancing"]);
    let g = says("KHR_draco", &|j| {
        j["meshes"][0]["primitives"][0]["extensions"] = json!({ "KHR_draco_mesh_compression": {} })
    });
    assert_eq!(g.unread, ["extension KHR_draco_mesh_compression"]);
    let g = says("KHR_lights_punctual", &|j| j["extensionsUsed"] = json!([]));
    assert!(g.unread.is_empty());
    assert!(with(|j| j["nodes"][1]["extras"] = json!({ "extensions": { "x": 1 } })).unwrap().problems.is_empty());

    // Lists where records belong, wherever they are.
    refused(Code::MalformedInput, "a list", |j| j["asset"] = json!([null, null, null, null, null, "2.0"]));
    refused(Code::MalformedInput, "a list", |j| j["nodes"][4] = json!([]));
    refused(Code::MalformedInput, "a list", |j| {
        j["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"] = json!([0])
    });
}

#[test]
fn cameras_and_lights_come_whole() {
    let light = json!({ "name": "key", "type": "spot", "color": [1, 0.5, 0], "intensity": 5000, "range": 3, "spot": { "innerConeAngle": 0.1, "outerConeAngle": 0.5 } });
    let g = with(|j| {
        j["extensions"]["KHR_lights_punctual"]["lights"][0] = light;
        // Not a whole number of 32 bits, and allowed here.
        j["cameras"][0]["perspective"]["zfar"] = json!(10_000_000_000u64);
    })
    .unwrap();
    let want = Light {
        name: Some("key".into()),
        kind: "spot",
        color: [1.0, 0.5, 0.0],
        intensity: 5000.0,
        range: Some(3.0),
        inner_cone: Some(0.1),
        outer_cone: Some(0.5),
    };
    assert_eq!(g.lights, [want]);
    assert_eq!(g.cameras, [Camera::Perspective { yfov: 0.7, aspect: Some(1.5), near: 0.1, far: Some(1e10) }]);
    refused(Code::MalformedInput, "another kind", |j| j["cameras"][0]["type"] = json!("orthographic"));
    refused(Code::MalformedInput, "cannot be", |j| j["cameras"][0]["perspective"]["znear"] = json!(-1));
    refused(Code::MalformedInput, "cannot be", |j| j["cameras"][0]["perspective"]["zfar"] = json!(0.05));
    refused(Code::MalformedInput, "cannot be", |j| {
        j["extensions"]["KHR_lights_punctual"]["lights"][0]["range"] = json!(0)
    });
}

/// A child that is turned by 45 degrees about y looks to (-1, 0, -1). Its parent moves that direction.
#[test]
fn a_mirror_or_a_stretch_above_leaves_no_turn() {
    let turned = |scale: Value| {
        let s = std::f64::consts::FRAC_PI_8;
        with(|j| {
            j["nodes"] = json!([{ "scale": scale, "children": [1] }, { "rotation": [0, s.sin(), 0, s.cos()] }, { "scale": [-1, 1, 1] }]);
            j["animations"] = json!([]);
            j["scenes"][0]["nodes"] = json!([0]);
        })
        .unwrap()
    };
    let look = |n: &Node| n.world.linear.map(|r| -r[2]);
    for (scale, aim, exact) in [
        ([1, 1, 1], [-1.0, -1.0], true),
        ([3, 3, 3], [-3.0, -3.0], true),
        ([-1, 1, 1], [1.0, -1.0], false),
        ([4, 1, 1], [-4.0, -1.0], false),
    ] {
        let g = turned(json!(scale));
        let got = look(&g.nodes[1]);
        let r = std::f64::consts::FRAC_1_SQRT_2;
        assert!((got[0] - aim[0] * r).abs() < 1e-12 && (got[2] - aim[1] * r).abs() < 1e-12, "{got:?}");
        assert_eq!(g.nodes[1].axes.is_some(), exact, "{scale:?}");
        assert!(g.nodes[2].axes.is_none() && g.unread.iter().any(|u| u.contains("sheared or mirrored")));
    }
    refused(Code::OutOfBounds, "node 1 moves", |j| {
        j["nodes"][1].as_object_mut().unwrap().remove("mesh");
        j["nodes"][0]["scale"] = json!([9000, 1, 1]);
    });
}

#[test]
fn names_of_files_are_decoded_once() {
    for good in ["oak.png", "a/b.png", "oak%20table.png", "h%C3%A9.png", "100%25.png", "a%2Fb.png"] {
        assert!(stays_beside(good), "{good}");
    }
    for bad in [
        "",
        "../a",
        "%2e%2e/a",
        "a%2F..%2Fb",
        "%2Fetc",
        "c%3A/a",
        "a%5Cb",
        "%",
        "%4",
        "%zz",
        "%+1",
        "a%00",
        "%ff",
        "a?b",
        "a#b",
        "http://a",
    ] {
        assert!(!stays_beside(bad), "{bad}");
    }
}

/// Broken versions that a second review found unnoticed.
#[test]
fn shared_and_second_things_are_kept_apart() {
    // Two parts share the indices up to 7, and the second one has only 7 places.
    refused(Code::MalformedInput, "accessor 1", |j| {
        let mut few = j["accessors"][0].clone();
        few["count"] = json!(7);
        j["accessors"].as_array_mut().unwrap().push(few);
        let part = json!({ "attributes": { "POSITION": 4 }, "indices": 1 });
        j["meshes"][0]["primitives"].as_array_mut().unwrap().push(part);
    });
    // The second scene is the one to show.
    let shown = |scene: Value| {
        let g = with(|j| {
            j["scenes"] = json!([{ "nodes": [0, 3] }, { "nodes": [4] }]);
            j["scene"] = scene;
        });
        g.unwrap().nodes.iter().map(|n| n.in_scene).collect::<Vec<_>>()
    };
    assert_eq!(shown(json!(1)), [false, false, false, false, true]);
    assert_eq!(shown(json!(null)), [true; 5]);
    // A second buffer without a name has no data in the file.
    refused(Code::Unsupported, "another file", |j| {
        j["buffers"] = json!([{ "byteLength": 200 }, { "byteLength": 200 }]);
        j["bufferViews"][0]["buffer"] = json!(1);
    });
}
