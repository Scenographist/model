//! The closed control documents, checked by hand against the contract. The
//! shared vectors hold every rule to the same answer as the schema.

use crate::json::{self, Json};
use crate::{Error, MAX_BUFFERS, PROTOCOL, Result};

const BIG: u64 = 1 << 40;
const SAFE: u64 = 9_007_199_254_740_991;
pub(crate) const ALIGN: u64 = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Request = 1,
    Response = 2,
    Cancel = 3,
    Ready = 4,
}
impl Kind {
    pub(crate) const ALL: [Kind; 4] = [Kind::Request, Kind::Response, Kind::Cancel, Kind::Ready];
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dtype {
    U8,
    I8,
    U16,
    I16,
    U32,
    I32,
    U64,
    I64,
    F16,
    F32,
    F64,
}
impl Dtype {
    pub const ALL: [(Dtype, &'static str, u64); 11] = [
        (Dtype::U8, "u8", 1),
        (Dtype::I8, "i8", 1),
        (Dtype::U16, "u16", 2),
        (Dtype::I16, "i16", 2),
        (Dtype::U32, "u32", 4),
        (Dtype::I32, "i32", 4),
        (Dtype::U64, "u64", 8),
        (Dtype::I64, "i64", 8),
        (Dtype::F16, "f16", 2),
        (Dtype::F32, "f32", 4),
        (Dtype::F64, "f64", 8),
    ];
    pub fn as_str(self) -> &'static str {
        Dtype::ALL.iter().find(|d| d.0 == self).map_or("", |d| d.1)
    }
    pub fn size(self) -> u64 {
        Dtype::ALL.iter().find(|d| d.0 == self).map_or(1, |d| d.2)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BufferInfo {
    pub name: String,
    pub dtype: Dtype,
    pub shape: Vec<u64>,
    pub strides: Vec<u64>,
    pub offset: u64,
    pub byte_length: u64,
    pub sha256: String,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Capability {
    pub name: String,
    pub version: u64,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeviceKind {
    Cpu,
    /// A GPU interface that a CPU carries out. Never report it as a GPU.
    SoftwareGpu,
    Gpu,
}
impl DeviceKind {
    const ALL: [(DeviceKind, &'static str); 3] =
        [(DeviceKind::Cpu, "cpu"), (DeviceKind::SoftwareGpu, "software-gpu"), (DeviceKind::Gpu, "gpu")];
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Device {
    pub kind: DeviceKind,
    pub name: String,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SchemaRef {
    pub schema_id: String,
    pub schema_sha256: String,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Budget {
    pub max_wall_ms: u64,
    pub max_memory_bytes: u64,
    pub max_output_bytes: u64,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Request {
    pub request_id: String,
    pub cancellation_id: String,
    pub account_id: String,
    pub project_id: Option<String>,
    /// Scene id, base revision and digest of the frozen scene.
    pub scene: Option<(String, u64, String)>,
    pub capability: Capability,
    /// Id, revision and SHA-256 of the admitted profile.
    pub profile: (String, String, String),
    pub budget: Budget,
    pub input: SchemaRef,
    pub input_text: String,
    pub output: SchemaRef,
    pub buffers: Vec<BufferInfo>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Completed,
    Refused,
    Cancelled,
    Failed,
}
impl Status {
    const ALL: [(Status, &'static str); 4] = [
        (Status::Completed, "completed"),
        (Status::Refused, "refused"),
        (Status::Cancelled, "cancelled"),
        (Status::Failed, "failed"),
    ];
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EvidenceKind {
    /// A script answered.
    Fixture,
    /// An algorithm ran, no model.
    Computed,
    Model,
}
impl EvidenceKind {
    const ALL: [(EvidenceKind, &'static str); 3] =
        [(EvidenceKind::Fixture, "fixture"), (EvidenceKind::Computed, "computed"), (EvidenceKind::Model, "model")];
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Output {
    pub schema: SchemaRef,
    pub text: String,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Evidence {
    pub kind: EvidenceKind,
    /// Name and version.
    pub runtime: (String, String),
    pub build: String,
    pub device: Device,
    pub profile_sha256: String,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Response {
    pub request_id: String,
    pub request_sha256: String,
    pub status: Status,
    pub output: Option<Output>,
    /// Code and message.
    pub error: Option<(String, String)>,
    pub buffers: Vec<BufferInfo>,
    pub wall_ms: u64,
    pub peak_memory_bytes: Option<u64>,
    pub evidence: Evidence,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cancel {
    pub cancellation_id: String,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ready {
    pub runtime: (String, String),
    pub build: String,
    pub capabilities: Vec<Capability>,
    /// A device, and why it is not available.
    pub devices: Vec<(Device, Option<String>)>,
    pub max_payload_bytes: u64,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Control {
    Request(Box<Request>),
    Response(Box<Response>),
    Cancel(Cancel),
    Ready(Ready),
}

// Reading -------------------------------------------------------------------

fn bad(path: &str, why: &str) -> Error {
    Error::new("CONTRACT_VIOLATION", format!("{path} {why}"))
}

/// An object with exactly the named fields.
fn fields<'a, const N: usize>(value: &'a Json, path: &str, names: [&str; N]) -> Result<[&'a Json; N]> {
    let Json::Object(found) = value else { return Err(bad(path, "is no object")) };
    if found.len() != N {
        return Err(bad(path, "has a missing or unknown key"));
    }
    let mut out = [&Json::Null; N];
    for (slot, name) in out.iter_mut().zip(names) {
        *slot = &found.iter().find(|(k, _)| k == name).ok_or_else(|| bad(path, "has a missing or unknown key"))?.1;
    }
    Ok(out)
}
fn text<'a>(value: &'a Json, path: &str, least: usize, most: usize) -> Result<&'a str> {
    match value {
        Json::Text(s) if (least..=most).contains(&s.chars().count()) => Ok(s),
        _ => Err(bad(path, "is no text of the allowed length")),
    }
}
fn matching(value: &Json, path: &str, rule: fn(&str) -> bool) -> Result<String> {
    match value {
        Json::Text(s) if rule(s) => Ok(s.clone()),
        _ => Err(bad(path, "does not have the required form")),
    }
}
fn whole(value: &Json, path: &str, least: u64, most: u64) -> Result<u64> {
    match value {
        Json::Number(n) if n.fract() == 0.0 && *n >= least as f64 && *n <= most as f64 => Ok(*n as u64),
        _ => Err(bad(path, "is no whole number in the allowed range")),
    }
}
fn list<'a>(value: &'a Json, path: &str, least: usize, most: usize) -> Result<&'a [Json]> {
    match value {
        Json::List(items) if (least..=most).contains(&items.len()) => Ok(items),
        _ => Err(bad(path, "is no list of the allowed length")),
    }
}
fn word<T: Copy>(value: &Json, path: &str, words: &[(T, &str)]) -> Result<T> {
    match value {
        Json::Text(s) => words.iter().find(|w| w.1 == s).map(|w| w.0),
        _ => None,
    }
    .ok_or_else(|| bad(path, "is none of the allowed words"))
}
fn maybe<T>(value: &Json, read: impl Fn(&Json) -> Result<T>) -> Result<Option<T>> {
    if *value == Json::Null { Ok(None) } else { read(value).map(Some) }
}

fn is_id(s: &str) -> bool {
    s.len() <= 128
        && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
}
fn is_hex(b: u8) -> bool {
    b.is_ascii_digit() || (b'a'..=b'f').contains(&b)
}
fn is_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(is_hex)
}
fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| if matches!(i, 8 | 13 | 18 | 23) { b == b'-' } else { is_hex(b) })
}
fn is_name(s: &str, most: usize, extra: &[u8]) -> bool {
    s.len() <= most
        && s.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || extra.contains(&b))
}
fn is_capability(s: &str) -> bool {
    (2..=4).contains(&s.split('.').count()) && s.split('.').all(|part| is_name(part, 32, b"-"))
}
fn is_code(s: &str) -> bool {
    s.len() <= 64
        && s.as_bytes().first().is_some_and(u8::is_ascii_uppercase)
        && s.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}

fn head(protocol: &Json, kind: &Json, name: &str) -> Result<()> {
    if *protocol != Json::text(PROTOCOL) || *kind != Json::text(name) {
        return Err(bad("/kind", "is another document"));
    }
    Ok(())
}
fn capability(value: &Json) -> Result<Capability> {
    let [name, version] = fields(value, "/capability", ["name", "version"])?;
    Ok(Capability {
        name: matching(name, "/capability/name", is_capability)?,
        version: whole(version, "/capability/version", 1, 1_000_000)?,
    })
}
fn schema(id: &Json, sha256: &Json) -> Result<SchemaRef> {
    Ok(SchemaRef {
        schema_id: matching(id, "/schemaId", is_id)?,
        schema_sha256: matching(sha256, "/schemaSha256", is_sha256)?,
    })
}
fn runtime(value: &Json) -> Result<(String, String)> {
    let [name, version] = fields(value, "/runtime", ["name", "version"])?;
    Ok((matching(name, "/runtime/name", is_id)?, matching(version, "/runtime/version", is_id)?))
}
fn device(kind: &Json, name: &Json) -> Result<Device> {
    Ok(Device {
        kind: word(kind, "/device/kind", &DeviceKind::ALL)?,
        name: text(name, "/device/name", 1, 200)?.to_owned(),
    })
}
fn sizes(value: &Json, path: &str) -> Result<Vec<u64>> {
    list(value, path, 1, 8)?.iter().map(|n| whole(n, path, 0, BIG)).collect()
}
fn buffers(value: &Json) -> Result<Vec<BufferInfo>> {
    let read = |b: &Json| {
        let [name, dtype, shape, strides, order, offset, length, sha256] = fields(
            b,
            "/buffers",
            ["name", "dtype", "shape", "strides", "byteOrder", "offset", "byteLength", "sha256"],
        )?;
        word(order, "/buffers/byteOrder", &[((), "little")])?;
        Ok(BufferInfo {
            name: matching(name, "/buffers/name", |s| is_name(s, 64, b"_"))?,
            dtype: word(dtype, "/buffers/dtype", &Dtype::ALL.map(|d| (d.0, d.1)))?,
            shape: sizes(shape, "/buffers/shape")?,
            strides: sizes(strides, "/buffers/strides")?,
            offset: whole(offset, "/buffers/offset", 0, BIG)?,
            byte_length: whole(length, "/buffers/byteLength", 0, BIG)?,
            sha256: matching(sha256, "/buffers/sha256", is_sha256)?,
        })
    };
    list(value, "/buffers", 0, MAX_BUFFERS)?.iter().map(read).collect()
}

fn request(value: &Json) -> Result<Request> {
    let [protocol, kind, id, cancellation, caller, scene, cap, profile, budget, input, output, bufs] = fields(
        value,
        "/",
        [
            "protocol",
            "kind",
            "requestId",
            "cancellationId",
            "caller",
            "scene",
            "capability",
            "profile",
            "budget",
            "input",
            "output",
            "buffers",
        ],
    )?;
    head(protocol, kind, "request")?;
    let [account, project] = fields(caller, "/caller", ["accountId", "projectId"])?;
    let [profile_id, revision, profile_sha] = fields(profile, "/profile", ["id", "revision", "sha256"])?;
    let [wall, memory, out] = fields(budget, "/budget", ["maxWallMs", "maxMemoryBytes", "maxOutputBytes"])?;
    let [in_id, in_sha, in_text] = fields(input, "/input", ["schemaId", "schemaSha256", "text"])?;
    let [out_id, out_sha] = fields(output, "/output", ["schemaId", "schemaSha256"])?;
    Ok(Request {
        request_id: matching(id, "/requestId", is_uuid)?,
        cancellation_id: matching(cancellation, "/cancellationId", is_uuid)?,
        account_id: matching(account, "/caller/accountId", is_id)?,
        project_id: maybe(project, |p| matching(p, "/caller/projectId", is_id))?,
        scene: maybe(scene, |s| {
            let [id, revision, sha] = fields(s, "/scene", ["sceneId", "baseRevision", "snapshotSha256"])?;
            Ok((
                matching(id, "/scene/sceneId", is_id)?,
                whole(revision, "/scene/baseRevision", 0, SAFE)?,
                matching(sha, "/scene/snapshotSha256", is_sha256)?,
            ))
        })?,
        capability: capability(cap)?,
        profile: (
            matching(profile_id, "/profile/id", is_id)?,
            matching(revision, "/profile/revision", is_id)?,
            matching(profile_sha, "/profile/sha256", is_sha256)?,
        ),
        budget: Budget {
            max_wall_ms: whole(wall, "/budget/maxWallMs", 1, 3_600_000)?,
            max_memory_bytes: whole(memory, "/budget/maxMemoryBytes", 1, BIG)?,
            max_output_bytes: whole(out, "/budget/maxOutputBytes", 1, 1 << 30)?,
        },
        input: schema(in_id, in_sha)?,
        input_text: text(in_text, "/input/text", 0, 1_000_000)?.to_owned(),
        output: schema(out_id, out_sha)?,
        buffers: buffers(bufs)?,
    })
}
fn response(value: &Json) -> Result<Response> {
    let [protocol, kind, id, sha, status, output, error, bufs, usage, evidence] = fields(
        value,
        "/",
        ["protocol", "kind", "requestId", "requestSha256", "status", "output", "error", "buffers", "usage", "evidence"],
    )?;
    head(protocol, kind, "response")?;
    let [wall, peak] = fields(usage, "/usage", ["wallMs", "peakMemoryBytes"])?;
    let [e_kind, run, build, dev, profile] =
        fields(evidence, "/evidence", ["kind", "runtime", "build", "device", "profileSha256"])?;
    let [d_kind, d_name] = fields(dev, "/evidence/device", ["kind", "name"])?;
    Ok(Response {
        request_id: matching(id, "/requestId", is_uuid)?,
        request_sha256: matching(sha, "/requestSha256", is_sha256)?,
        status: word(status, "/status", &Status::ALL)?,
        output: maybe(output, |o| {
            let [id, sha, body] = fields(o, "/output", ["schemaId", "schemaSha256", "text"])?;
            Ok(Output { schema: schema(id, sha)?, text: text(body, "/output/text", 0, 1_000_000)?.to_owned() })
        })?,
        error: maybe(error, |e| {
            let [code, message] = fields(e, "/error", ["code", "message"])?;
            Ok((matching(code, "/error/code", is_code)?, text(message, "/error/message", 0, 1000)?.to_owned()))
        })?,
        buffers: buffers(bufs)?,
        wall_ms: whole(wall, "/usage/wallMs", 0, BIG)?,
        peak_memory_bytes: maybe(peak, |p| whole(p, "/usage/peakMemoryBytes", 0, BIG))?,
        evidence: Evidence {
            kind: word(e_kind, "/evidence/kind", &EvidenceKind::ALL)?,
            runtime: runtime(run)?,
            build: matching(build, "/evidence/build", is_id)?,
            device: device(d_kind, d_name)?,
            profile_sha256: matching(profile, "/evidence/profileSha256", is_sha256)?,
        },
    })
}
fn ready(value: &Json) -> Result<Ready> {
    let [protocol, kind, run, build, caps, devices, most] =
        fields(value, "/", ["protocol", "kind", "runtime", "build", "capabilities", "devices", "maxPayloadBytes"])?;
    head(protocol, kind, "ready")?;
    let read_device = |d: &Json| {
        let [kind, name, available, reason] = fields(d, "/devices", ["kind", "name", "available", "reason"])?;
        let reason = maybe(reason, |r| Ok(text(r, "/devices/reason", 1, 300)?.to_owned()))?;
        match (available, reason) {
            (Json::Bool(true), None) => Ok((device(kind, name)?, None)),
            (Json::Bool(false), Some(why)) => Ok((device(kind, name)?, Some(why))),
            _ => Err(bad("/devices", "must give a reason exactly when a device is not available")),
        }
    };
    Ok(Ready {
        runtime: runtime(run)?,
        build: matching(build, "/build", is_id)?,
        capabilities: list(caps, "/capabilities", 0, 256)?.iter().map(capability).collect::<Result<_>>()?,
        devices: list(devices, "/devices", 1, 16)?.iter().map(read_device).collect::<Result<_>>()?,
        max_payload_bytes: whole(most, "/maxPayloadBytes", 0, 1 << 30)?,
    })
}

pub(crate) fn check_control(kind: Kind, value: &Json) -> Result<Control> {
    Ok(match kind {
        Kind::Request => Control::Request(Box::new(request(value)?)),
        Kind::Response => Control::Response(Box::new(response(value)?)),
        Kind::Cancel => {
            let [protocol, kind, id] = fields(value, "/", ["protocol", "kind", "cancellationId"])?;
            head(protocol, kind, "cancel")?;
            Control::Cancel(Cancel { cancellation_id: matching(id, "/cancellationId", is_uuid)? })
        }
        Kind::Ready => Control::Ready(ready(value)?),
    })
}
pub fn read_control(kind: Kind, bytes: &[u8]) -> Result<Control> {
    let text = std::str::from_utf8(bytes).map_err(|_| Error::new("MALFORMED_JSON", "not UTF-8"))?;
    let value = json::parse(text)?;
    if json::canonical(&value)? != text {
        return Err(Error::new("NOT_CANONICAL", "the document is not in its one canonical form"));
    }
    check_control(kind, &value)
}

// Writing -------------------------------------------------------------------

fn named<T: Copy + PartialEq>(value: T, words: &[(T, &str)]) -> Json {
    words.iter().find(|w| w.0 == value).map_or(Json::Null, |w| Json::text(w.1))
}
fn optional(value: Option<&String>) -> Json {
    value.map_or(Json::Null, Json::text)
}
fn wholes(values: &[u64]) -> Result<Json> {
    Ok(Json::List(values.iter().map(|n| Json::whole(*n)).collect::<Result<_>>()?))
}
fn write_runtime(r: &(String, String)) -> Json {
    Json::object([("name", Json::text(&r.0)), ("version", Json::text(&r.1))])
}
fn write_capability(c: &Capability) -> Result<Json> {
    Ok(Json::object([("name", Json::text(&c.name)), ("version", Json::whole(c.version)?)]))
}
fn write_buffer(b: &BufferInfo) -> Result<Json> {
    Ok(Json::object([
        ("name", Json::text(&b.name)),
        ("dtype", Json::text(b.dtype.as_str())),
        ("shape", wholes(&b.shape)?),
        ("strides", wholes(&b.strides)?),
        ("byteOrder", Json::text("little")),
        ("offset", Json::whole(b.offset)?),
        ("byteLength", Json::whole(b.byte_length)?),
        ("sha256", Json::text(&b.sha256)),
    ]))
}
fn write_buffers(buffers: &[BufferInfo]) -> Result<Json> {
    Ok(Json::List(buffers.iter().map(write_buffer).collect::<Result<_>>()?))
}

impl Control {
    pub fn kind(&self) -> Kind {
        match self {
            Control::Request(_) => Kind::Request,
            Control::Response(_) => Kind::Response,
            Control::Cancel(_) => Kind::Cancel,
            Control::Ready(_) => Kind::Ready,
        }
    }
    pub fn buffers(&self) -> &[BufferInfo] {
        match self {
            Control::Request(r) => &r.buffers,
            Control::Response(r) => &r.buffers,
            Control::Cancel(_) | Control::Ready(_) => &[],
        }
    }
    pub fn to_json(&self) -> Result<Json> {
        let protocol = ("protocol", Json::text(PROTOCOL));
        Ok(match self {
            Control::Request(r) => Json::object([
                protocol,
                ("kind", Json::text("request")),
                ("requestId", Json::text(&r.request_id)),
                ("cancellationId", Json::text(&r.cancellation_id)),
                (
                    "caller",
                    Json::object([
                        ("accountId", Json::text(&r.account_id)),
                        ("projectId", optional(r.project_id.as_ref())),
                    ]),
                ),
                (
                    "scene",
                    match &r.scene {
                        None => Json::Null,
                        Some((id, revision, sha)) => Json::object([
                            ("sceneId", Json::text(id)),
                            ("baseRevision", Json::whole(*revision)?),
                            ("snapshotSha256", Json::text(sha)),
                        ]),
                    },
                ),
                ("capability", write_capability(&r.capability)?),
                (
                    "profile",
                    Json::object([
                        ("id", Json::text(&r.profile.0)),
                        ("revision", Json::text(&r.profile.1)),
                        ("sha256", Json::text(&r.profile.2)),
                    ]),
                ),
                (
                    "budget",
                    Json::object([
                        ("maxWallMs", Json::whole(r.budget.max_wall_ms)?),
                        ("maxMemoryBytes", Json::whole(r.budget.max_memory_bytes)?),
                        ("maxOutputBytes", Json::whole(r.budget.max_output_bytes)?),
                    ]),
                ),
                (
                    "input",
                    Json::object([
                        ("schemaId", Json::text(&r.input.schema_id)),
                        ("schemaSha256", Json::text(&r.input.schema_sha256)),
                        ("text", Json::text(&r.input_text)),
                    ]),
                ),
                (
                    "output",
                    Json::object([
                        ("schemaId", Json::text(&r.output.schema_id)),
                        ("schemaSha256", Json::text(&r.output.schema_sha256)),
                    ]),
                ),
                ("buffers", write_buffers(&r.buffers)?),
            ]),
            Control::Response(r) => Json::object([
                protocol,
                ("kind", Json::text("response")),
                ("requestId", Json::text(&r.request_id)),
                ("requestSha256", Json::text(&r.request_sha256)),
                ("status", named(r.status, &Status::ALL)),
                (
                    "output",
                    r.output.as_ref().map_or(Json::Null, |o| {
                        Json::object([
                            ("schemaId", Json::text(&o.schema.schema_id)),
                            ("schemaSha256", Json::text(&o.schema.schema_sha256)),
                            ("text", Json::text(&o.text)),
                        ])
                    }),
                ),
                (
                    "error",
                    r.error.as_ref().map_or(Json::Null, |(code, message)| {
                        Json::object([("code", Json::text(code)), ("message", Json::text(message))])
                    }),
                ),
                ("buffers", write_buffers(&r.buffers)?),
                (
                    "usage",
                    Json::object([
                        ("wallMs", Json::whole(r.wall_ms)?),
                        ("peakMemoryBytes", r.peak_memory_bytes.map_or(Ok(Json::Null), Json::whole)?),
                    ]),
                ),
                (
                    "evidence",
                    Json::object([
                        ("kind", named(r.evidence.kind, &EvidenceKind::ALL)),
                        ("runtime", write_runtime(&r.evidence.runtime)),
                        ("build", Json::text(&r.evidence.build)),
                        (
                            "device",
                            Json::object([
                                ("kind", named(r.evidence.device.kind, &DeviceKind::ALL)),
                                ("name", Json::text(&r.evidence.device.name)),
                            ]),
                        ),
                        ("profileSha256", Json::text(&r.evidence.profile_sha256)),
                    ]),
                ),
            ]),
            Control::Cancel(c) => Json::object([
                protocol,
                ("kind", Json::text("cancel")),
                ("cancellationId", Json::text(&c.cancellation_id)),
            ]),
            Control::Ready(r) => Json::object([
                protocol,
                ("kind", Json::text("ready")),
                ("runtime", write_runtime(&r.runtime)),
                ("build", Json::text(&r.build)),
                ("capabilities", Json::List(r.capabilities.iter().map(write_capability).collect::<Result<_>>()?)),
                (
                    "devices",
                    Json::List(
                        r.devices
                            .iter()
                            .map(|(d, reason)| {
                                Json::object([
                                    ("kind", named(d.kind, &DeviceKind::ALL)),
                                    ("name", Json::text(&d.name)),
                                    ("available", Json::Bool(reason.is_none())),
                                    ("reason", optional(reason.as_ref())),
                                ])
                            })
                            .collect(),
                    ),
                ),
                ("maxPayloadBytes", Json::whole(r.max_payload_bytes)?),
            ]),
        })
    }
}

// Buffers -------------------------------------------------------------------

/// The size with its padding. The caller has checked that it is at most 2^40.
pub(crate) fn padded(size: u64) -> u64 {
    size.div_ceil(ALIGN) * ALIGN
}
/// Row-major strides in bytes, and the size. `None` when it is too large.
pub fn layout(dtype: Dtype, shape: &[u64]) -> Option<(Vec<u64>, u64)> {
    let mut strides = vec![0; shape.len()];
    let mut step = dtype.size();
    for (stride, size) in strides.iter_mut().zip(shape).rev() {
        *stride = step;
        step = step.checked_mul(*size).filter(|s| *s <= BIG)?;
    }
    Some((strides, step))
}
/// The descriptors must describe exactly this payload: no gap, overlap or repeated name.
pub fn check_buffers(buffers: &[BufferInfo], payload_bytes: u64) -> Result<()> {
    let wrong = |why: String| Err(Error::new("BUFFER_MISMATCH", why));
    let mut at = 0u64;
    for (i, b) in buffers.iter().enumerate() {
        if buffers[..i].iter().any(|other| other.name == b.name) {
            return wrong(format!("{} is there twice", b.name));
        }
        if layout(b.dtype, &b.shape).as_ref() != Some(&(b.strides.clone(), b.byte_length)) {
            return wrong(format!("{}: shape, strides and length disagree", b.name));
        }
        if b.offset != at {
            return wrong(format!("{}: wrong offset", b.name));
        }
        at += padded(b.byte_length);
    }
    if at != payload_bytes {
        return wrong("the payload has another size".to_owned());
    }
    Ok(())
}
