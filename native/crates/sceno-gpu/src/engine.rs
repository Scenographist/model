//! One open device and bounded work on it.
use crate::Refusal;
use crate::device::{Class, Kind, classify};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

/// The kind of device that the caller needs. There is no "any": software in place of a GPU has to be asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Want {
    Software,
    /// A GPU of any maker.
    Hardware,
    Nvidia,
    Apple,
}
impl Want {
    pub fn name(self) -> &'static str {
        match self {
            Self::Software => "software",
            Self::Hardware => "hardware",
            Self::Nvidia => "nvidia",
            Self::Apple => "apple",
        }
    }
    pub fn takes(self, class: Class) -> bool {
        match self {
            Self::Software => class == Class::SoftwareVulkan,
            Self::Hardware => class.is_gpu(),
            Self::Nvidia => class == Class::NvidiaGpu,
            Self::Apple => class == Class::AppleGpu,
        }
    }
}

type Compiled = (wgpu::BindGroupLayout, wgpu::ComputePipeline);

/// The error of a set of scopes, if there was one. The innermost scope is closed first.
fn caught(scopes: [wgpu::ErrorScopeGuard; 3]) -> Option<wgpu::Error> {
    scopes.into_iter().rev().map(|s| pollster::block_on(s.pop())).fold(None, |a, b| a.or(b))
}

/// All buffers of one job together.
pub const MAX_JOB_BYTES: u64 = 1 << 30;

#[derive(Debug, Clone, Default)]
pub struct Cancel(Arc<AtomicBool>);
impl Cancel {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// One submission: the uniform it reads at binding 0, and its workgroups.
#[derive(Debug, Clone, Copy)]
pub struct Batch {
    pub uniform: [u32; 4],
    pub groups: [u32; 3],
}

/// Binding 0 is the batch's uniform, then the inputs in order, then the output.
pub struct Job<'a> {
    pub shader: &'a str,
    pub entry: &'a str,
    pub inputs: &'a [&'a [u8]],
    pub output_bytes: u64,
    /// Submitted and waited for one at a time, so that cancelling takes effect between them.
    pub batches: &'a [Batch],
    pub deadline: Duration,
}

/// Wall time as the caller sees it. `total` includes everything else.
#[derive(Debug, Clone, Copy, Default)]
pub struct Timing {
    /// Checking the job and compiling its shader.
    pub prepare: Duration,
    pub upload: Duration,
    /// Writing down and handing over the batches.
    pub dispatch: Duration,
    /// Waiting for the batches. A device may start before this, so it is what the host sees and not a device clock.
    pub compute: Duration,
    pub readback: Duration,
    pub total: Duration,
}

pub struct Engine {
    device: wgpu::Device,
    queue: wgpu::Queue,
    pub info: wgpu::AdapterInfo,
    pub kind: Kind,
    pub class: Class,
    pub limits: wgpu::Limits,
    lost: Arc<Mutex<Option<String>>>,
    /// Compiled once per shader, entry point and number of inputs.
    pipelines: Mutex<HashMap<(String, String, usize), Compiled>>,
}

pub fn instance() -> wgpu::Instance {
    let mut desc = wgpu::InstanceDescriptor::new_without_display_handle();
    desc.backends = wgpu::Backends::VULKAN | wgpu::Backends::METAL;
    wgpu::Instance::new(desc)
}

pub fn adapters() -> Vec<wgpu::Adapter> {
    pollster::block_on(instance().enumerate_adapters(wgpu::Backends::all()))
}

pub fn kind_of(info: &wgpu::AdapterInfo) -> Kind {
    classify(info.device_type, &[&info.name, &info.driver, &info.driver_info])
}

fn memory_left(meminfo: &str) -> Option<u64> {
    let line = meminfo.lines().find_map(|l| l.strip_prefix("MemAvailable:"))?;
    line.trim().strip_suffix(" kB")?.trim().parse::<u64>().ok()?.checked_mul(1024)
}

#[cfg(test)]
#[test]
fn reads_how_much_memory_is_left() {
    assert_eq!(memory_left("MemTotal: 9 kB\nMemAvailable:    12 kB\nX: 1 kB\n"), Some(12_288));
    for bad in ["", "MemAvailable: 12", "MemAvailable: x kB", "MemAvailable: 18446744073709551615 kB"] {
        assert_eq!(memory_left(bad), None);
    }
}

impl Engine {
    pub fn open(want: Want) -> Result<Self, Refusal> {
        Self::choose(adapters(), want)
    }

    /// The first adapter of the kind that was asked for. Never one of another kind.
    pub fn choose(list: Vec<wgpu::Adapter>, want: Want) -> Result<Self, Refusal> {
        if list.is_empty() {
            return Err(Refusal::NoAdapter("this machine offers no Vulkan or Metal adapter".into()));
        }
        let seen: Vec<String> = list
            .iter()
            .map(|a| {
                let i = a.get_info();
                format!("{} ({})", i.name, Class::of(&i).name())
            })
            .collect();
        let adapter = list
            .into_iter()
            .find(|a| want.takes(Class::of(&a.get_info())))
            .ok_or_else(|| Refusal::WrongKind(format!("asked for {}, found only {}", want.name(), seen.join(", "))))?;
        Self::on(&adapter)
    }

    pub fn on(adapter: &wgpu::Adapter) -> Result<Self, Refusal> {
        let info = adapter.get_info();
        let offered = adapter.limits();
        // The portable defaults, with only the sizes raised to what the adapter offers.
        let required_limits = wgpu::Limits {
            max_storage_buffer_binding_size: offered.max_storage_buffer_binding_size.min(MAX_JOB_BYTES),
            max_buffer_size: offered.max_buffer_size.min(MAX_JOB_BYTES),
            ..wgpu::Limits::default()
        };
        let descriptor = wgpu::DeviceDescriptor { required_limits, ..Default::default() };
        let (device, queue) =
            pollster::block_on(adapter.request_device(&descriptor)).map_err(|e| Refusal::Device(e.to_string()))?;
        let lost = Arc::new(Mutex::new(None));
        let note = lost.clone();
        device.set_device_lost_callback(move |reason, message| {
            *note.lock().unwrap() = Some(format!("{reason:?} {message}").trim().to_string());
        });
        let limits = device.limits();
        Ok(Self {
            device,
            queue,
            kind: kind_of(&info),
            class: Class::of(&info),
            info,
            limits,
            lost,
            pipelines: Mutex::default(),
        })
    }

    pub fn lost(&self) -> Option<String> {
        self.lost.lock().unwrap().clone()
    }

    /// Gives the device up, as a driver reset would.
    pub fn destroy(&self) {
        self.device.destroy();
        let _ = self.device.poll(wgpu::PollType::Poll);
        self.lost.lock().unwrap().get_or_insert_with(|| "Destroyed".into());
    }

    fn check(&self, job: &Job) -> Result<(), Refusal> {
        let l = &self.limits;
        let binding = l.max_storage_buffer_binding_size.min(l.max_buffer_size);
        let mut total = 0u64;
        for bytes in job.inputs.iter().map(|b| b.len() as u64).chain([job.output_bytes]) {
            if bytes == 0 || bytes % 4 != 0 {
                return Err(Refusal::BadInput(format!(
                    "a buffer of {bytes} bytes: it must hold at least one whole 32-bit word"
                )));
            }
            if bytes > binding {
                return Err(Refusal::OverLimit(format!(
                    "a buffer of {bytes} bytes, and this device binds at most {binding}"
                )));
            }
            total = total.saturating_add(bytes);
        }
        // Everything is held twice: an input also in the memory it is copied from, the output also where the host reads it.
        total = total.saturating_mul(2);
        if total > MAX_JOB_BYTES {
            return Err(Refusal::OverLimit(format!("{total} bytes in one job, and the budget is {MAX_JOB_BYTES}")));
        }
        // A software device takes its memory from this machine. How much a GPU has left, wgpu does not say.
        if let Some(left) = (self.kind == Kind::Software)
            .then(|| std::fs::read_to_string("/proc/meminfo").ok())
            .flatten()
            .and_then(|m| memory_left(&m))
            && total > left
        {
            return Err(Refusal::OutOfMemory(format!("{total} bytes in one job, and this machine has {left} left")));
        }
        if job.inputs.len() as u32 + 1 > l.max_storage_buffers_per_shader_stage {
            return Err(Refusal::OverLimit(format!(
                "{} buffers, and this device takes {}",
                job.inputs.len() + 1,
                l.max_storage_buffers_per_shader_stage
            )));
        }
        if job.batches.is_empty() {
            return Err(Refusal::BadInput("no batches".into()));
        }
        for b in job.batches {
            if b.groups.contains(&0) {
                return Err(Refusal::BadInput("a batch without workgroups".into()));
            }
            if b.groups.iter().any(|g| *g > l.max_compute_workgroups_per_dimension) {
                return Err(Refusal::OverLimit(format!(
                    "{:?} workgroups, and this device takes {} on a side",
                    b.groups, l.max_compute_workgroups_per_dimension
                )));
            }
        }
        Ok(())
    }

    fn failed(&self, message: String) -> Refusal {
        match self.lost() {
            Some(why) => Refusal::Lost(why),
            None => Refusal::Device(message),
        }
    }

    fn refused(&self, error: &wgpu::Error) -> Refusal {
        match (self.lost(), error) {
            (Some(why), _) => Refusal::Lost(why),
            (None, wgpu::Error::OutOfMemory { .. }) => {
                Refusal::OutOfMemory("the device could not get the memory for this job".into())
            }
            (None, e) => Refusal::Device(e.to_string()),
        }
    }

    /// Waits for what was submitted. A device that does not answer in time is given up: its work may still be running.
    fn wait(&self, index: Option<wgpu::SubmissionIndex>, until: Instant) -> Result<(), Refusal> {
        let Some(index) = index else { return Err(self.failed("the device did not take the work".into())) };
        let timeout = Some(until.saturating_duration_since(Instant::now()));
        match self.device.poll(wgpu::PollType::Wait { submission_index: Some(index), timeout }) {
            Ok(_) => match self.lost() {
                Some(why) => Err(Refusal::Lost(why)),
                None => Ok(()),
            },
            Err(wgpu::PollError::Timeout) => {
                self.lost.lock().unwrap().get_or_insert_with(|| "it did not finish in time".into());
                Err(Refusal::TimedOut("the device did not finish before the deadline".into()))
            }
            Err(e) => Err(self.failed(e.to_string())),
        }
    }

    fn scopes(&self) -> [wgpu::ErrorScopeGuard; 3] {
        [wgpu::ErrorFilter::Internal, wgpu::ErrorFilter::OutOfMemory, wgpu::ErrorFilter::Validation]
            .map(|f| self.device.push_error_scope(f))
    }

    /// The pipeline of this job, compiled if this engine has not seen it.
    fn pipeline(&self, job: &Job) -> Result<Compiled, Refusal> {
        let key = (job.shader.to_string(), job.entry.to_string(), job.inputs.len());
        if let Some(known) = self.pipelines.lock().unwrap().get(&key) {
            return Ok(known.clone());
        }
        let scopes = self.scopes();
        let module = self.device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: None,
            source: wgpu::ShaderSource::Wgsl(job.shader.into()),
        });
        let entry = |binding, ty| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::COMPUTE,
            count: None,
            ty: wgpu::BindingType::Buffer { ty, has_dynamic_offset: false, min_binding_size: None },
        };
        let storage = |read_only| wgpu::BufferBindingType::Storage { read_only };
        let last = job.inputs.len() as u32 + 1;
        let mut entries = vec![entry(0, wgpu::BufferBindingType::Uniform)];
        entries.extend((1..last).map(|b| entry(b, storage(true))));
        entries.push(entry(last, storage(false)));
        let layout =
            self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: None, entries: &entries });
        let pipeline_layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[Some(&layout)],
            immediate_size: 0,
        });
        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: None,
            layout: Some(&pipeline_layout),
            module: &module,
            entry_point: Some(job.entry),
            compilation_options: Default::default(),
            cache: None,
        });
        if let Some(e) = caught(scopes) {
            return Err(match self.refused(&e) {
                Refusal::Device(e) => Refusal::InvalidShader(e),
                other => other,
            });
        }
        self.pipelines.lock().unwrap().insert(key, (layout.clone(), pipeline.clone()));
        Ok((layout, pipeline))
    }

    /// Runs a job to its end and returns the whole output, or refuses. Never part of an output.
    pub fn run(&self, job: &Job, cancel: &Cancel) -> Result<(Vec<u8>, Timing), Refusal> {
        let Some(until) = Instant::now().checked_add(job.deadline) else {
            return Err(Refusal::BadInput("a deadline past the end of the clock".into()));
        };
        self.run_before(job, cancel, until)
    }

    /// The caller can give the device the same deadline as its host-side work.
    pub(crate) fn run_before(&self, job: &Job, cancel: &Cancel, until: Instant) -> Result<(Vec<u8>, Timing), Refusal> {
        let start = Instant::now();
        if let Some(why) = self.lost() {
            return Err(Refusal::Lost(why));
        }
        self.check(job)?;
        if cancel.is_cancelled() {
            return Err(Refusal::Cancelled);
        }
        if Instant::now() >= until {
            return Err(Refusal::TimedOut("the deadline passed before submitting the job".into()));
        }

        let (layout, pipeline) = self.pipeline(job)?;
        let prepared = Instant::now();

        let scopes = self.scopes();
        let make = |size, usage| {
            self.device.create_buffer(&wgpu::BufferDescriptor { label: None, size, usage, mapped_at_creation: false })
        };
        let inputs: Vec<wgpu::Buffer> = job
            .inputs
            .iter()
            .map(|bytes| {
                let b = make(bytes.len() as u64, wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST);
                self.queue.write_buffer(&b, 0, bytes);
                b
            })
            .collect();
        let output = make(job.output_bytes, wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC);
        let back = make(job.output_bytes, wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ);
        let index = self.queue.submit([]);
        if let Some(e) = caught(scopes) {
            return Err(self.refused(&e));
        }
        self.wait(index, until)?;
        let uploaded = Instant::now();

        let mut dispatch = Duration::ZERO;
        for batch in job.batches {
            let begun = Instant::now();
            if cancel.is_cancelled() {
                return Err(Refusal::Cancelled);
            }
            let scope = self.device.push_error_scope(wgpu::ErrorFilter::Validation);
            let uniform = make(16, wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST);
            let words: Vec<u8> = batch.uniform.iter().flat_map(|w| w.to_le_bytes()).collect();
            self.queue.write_buffer(&uniform, 0, &words);
            let bound: Vec<wgpu::BindGroupEntry> = [&uniform]
                .into_iter()
                .chain(&inputs)
                .chain([&output])
                .enumerate()
                .map(|(i, b)| wgpu::BindGroupEntry { binding: i as u32, resource: b.as_entire_binding() })
                .collect();
            let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: None,
                layout: &layout,
                entries: &bound,
            });
            let mut encoder = self.device.create_command_encoder(&Default::default());
            {
                let mut pass = encoder.begin_compute_pass(&Default::default());
                pass.set_pipeline(&pipeline);
                pass.set_bind_group(0, &group, &[]);
                pass.dispatch_workgroups(batch.groups[0], batch.groups[1], batch.groups[2]);
            }
            let index = self.queue.submit([encoder.finish()]);
            if let Some(e) = pollster::block_on(scope.pop()) {
                return Err(self.refused(&e));
            }
            dispatch += begun.elapsed();
            self.wait(index, until)?;
        }
        let computed = Instant::now();
        if cancel.is_cancelled() {
            return Err(Refusal::Cancelled);
        }

        let scope = self.device.push_error_scope(wgpu::ErrorFilter::Validation);
        let mut encoder = self.device.create_command_encoder(&Default::default());
        encoder.copy_buffer_to_buffer(&output, 0, &back, 0, job.output_bytes);
        let index = self.queue.submit([encoder.finish()]);
        let (tell, told) = mpsc::channel();
        back.map_async(wgpu::MapMode::Read, .., move |r| {
            let _ = tell.send(r);
        });
        if let Some(e) = pollster::block_on(scope.pop()) {
            return Err(self.failed(e.to_string()));
        }
        self.wait(index, until)?;
        match told.try_recv() {
            Ok(Ok(())) => {}
            Ok(Err(e)) => return Err(self.failed(e.to_string())),
            Err(_) => return Err(self.failed("the output was never mapped".into())),
        }
        let mapped = back.get_mapped_range(..).map_err(|e| self.failed(e.to_string()))?;
        let mut bytes = Vec::new();
        bytes
            .try_reserve_exact(mapped.len())
            .map_err(|_| Refusal::OutOfMemory("this process could not get the memory for the output".into()))?;
        bytes.extend_from_slice(&mapped);
        if let Some(why) = self.lost() {
            return Err(Refusal::Lost(why));
        }
        if cancel.is_cancelled() {
            return Err(Refusal::Cancelled);
        }
        let end = Instant::now();
        if end >= until {
            return Err(Refusal::TimedOut("the device result was not ready before the deadline".into()));
        }
        Ok((
            bytes,
            Timing {
                prepare: prepared - start,
                upload: uploaded - prepared,
                dispatch,
                compute: computed - uploaded - dispatch,
                readback: end - computed,
                total: end - start,
            },
        ))
    }
}
