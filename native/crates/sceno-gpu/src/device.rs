//! What an adapter is. The names follow `shared/device-class.ts` in the product, so that both sides agree.

/// Names that mean a CPU, or a CPU program that implements a GPU API.
const SOFTWARE: &[&str] = &[
    "llvmpipe",
    "lavapipe",
    "softpipe",
    "swiftshader",
    "subzero",
    "swrast",
    "osmesa",
    "mesaoffscreen",
    "microsoftbasicrender",
    "basicrenderdriver",
    "warp",
    "cpureference",
    "scenographistcpu",
];
/// Remote or shared adapters. The device behind them is not known.
const VIRTUAL: &[&str] =
    &["virgl", "virtio", "venus", "vmwaresvga", "svga3d", "paravirtual", "parallelsdisplay", "qxl", "bochs", "cirrus"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// A program on the CPU.
    Software,
    /// The driver says it is a GPU, and nothing contradicts it. That is a report, not a proof.
    ReportedHardware,
    Unknown,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Software => "software",
            Self::ReportedHardware => "reported-hardware",
            Self::Unknown => "unknown",
        }
    }

    /// The device kind of the native compute protocol (#222). An unknown device cannot be named there.
    pub fn protocol(self) -> Option<&'static str> {
        match self {
            Self::Software => Some("software-gpu"),
            Self::ReportedHardware => Some("gpu"),
            Self::Unknown => None,
        }
    }
}

/// `reported` is the type that the driver gives. Any sign of software wins over it.
pub fn classify(reported: wgpu::DeviceType, names: &[&str]) -> Kind {
    let lower: Vec<String> = names.iter().map(|n| n.to_lowercase()).collect();
    let flat: String = lower
        .iter()
        .map(|n| n.chars().filter(char::is_ascii_alphanumeric).collect::<String>())
        .collect::<Vec<_>>()
        .join("|");
    let word = |w: &str| lower.iter().any(|n| n.split(|c: char| !c.is_ascii_alphanumeric()).any(|x| x == w));
    if reported == wgpu::DeviceType::Cpu || SOFTWARE.iter().any(|s| flat.contains(s)) || word("cpu") || word("software")
    {
        Kind::Software
    } else if VIRTUAL.iter().any(|s| flat.contains(s)) {
        Kind::Unknown
    } else {
        match reported {
            wgpu::DeviceType::DiscreteGpu | wgpu::DeviceType::IntegratedGpu => Kind::ReportedHardware,
            _ => Kind::Unknown,
        }
    }
}

/// The groups that results are reported in. What was measured in one says nothing about another.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Class {
    Cpu,
    /// A program on the CPU that takes Vulkan calls.
    SoftwareVulkan,
    /// Hardware as far as the driver says, by who made it.
    NvidiaGpu,
    AppleGpu,
    OtherGpu,
    Unknown,
}

const NVIDIA: u32 = 0x10de;
const APPLE: u32 = 0x106b;

impl Class {
    pub fn name(self) -> &'static str {
        match self {
            Self::Cpu => "cpu",
            Self::SoftwareVulkan => "software-vulkan",
            Self::NvidiaGpu => "nvidia-gpu",
            Self::AppleGpu => "apple-gpu",
            Self::OtherGpu => "other-gpu",
            Self::Unknown => "unknown",
        }
    }

    pub fn is_gpu(self) -> bool {
        matches!(self, Self::NvidiaGpu | Self::AppleGpu | Self::OtherGpu)
    }

    /// A vendor counts only if number, name and backend agree. A contradiction makes the device unknown.
    pub fn of(info: &wgpu::AdapterInfo) -> Self {
        let names = [info.name.as_str(), info.driver.as_str(), info.driver_info.as_str()];
        match classify(info.device_type, &names) {
            Kind::Software => Self::SoftwareVulkan,
            Kind::Unknown => Self::Unknown,
            Kind::ReportedHardware => {
                let name = info.name.to_lowercase();
                let metal = info.backend == wgpu::Backend::Metal;
                let says = |n: &str| name.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| w == n);
                let nvidia = info.vendor == NVIDIA || (metal && info.vendor == 0 && says("nvidia"));
                // Metal gives no vendor number.
                let apple = info.vendor == APPLE || (metal && info.vendor == 0 && says("apple"));
                match (nvidia, apple) {
                    (true, false) if !says("apple") && !says("amd") && !says("intel") => Self::NvidiaGpu,
                    (false, true) if !says("nvidia") => Self::AppleGpu,
                    (false, false) if !says("nvidia") && !says("apple") => Self::OtherGpu,
                    _ => Self::Unknown,
                }
            }
        }
    }
}

pub fn type_name(t: wgpu::DeviceType) -> &'static str {
    match t {
        wgpu::DeviceType::Cpu => "cpu",
        wgpu::DeviceType::DiscreteGpu => "discrete",
        wgpu::DeviceType::IntegratedGpu => "integrated",
        wgpu::DeviceType::VirtualGpu => "virtual",
        wgpu::DeviceType::Other => "other",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use wgpu::DeviceType::*;

    #[test]
    fn a_software_device_is_never_hardware_whatever_type_it_reports() {
        for (reported, name) in [
            (Cpu, "Some GPU"),
            (DiscreteGpu, "llvmpipe (LLVM 20.1.2, 256 bits)"),
            (IntegratedGpu, "Swift Shader Device (Subzero)"),
            (DiscreteGpu, "Software Rasterizer"),
            (Other, "CPU reference"),
        ] {
            assert_eq!(classify(reported, &[name, ""]), Kind::Software, "{name}");
        }
        assert_eq!(
            classify(DiscreteGpu, &["Fine name", "Mesa llvmpipe"]),
            Kind::Software,
            "the driver name counts too"
        );
    }

    #[test]
    fn a_vendor_counts_only_if_everything_agrees() {
        let of = |name: &str, vendor, backend, device_type| {
            Class::of(&wgpu::AdapterInfo { name: name.into(), vendor, ..wgpu::AdapterInfo::new(device_type, backend) })
        };
        use wgpu::Backend::{Metal, Vulkan};
        assert_eq!(of("NVIDIA RTX A6000", NVIDIA, Vulkan, DiscreteGpu), Class::NvidiaGpu);
        assert_eq!(of("Tesla T4", NVIDIA, Vulkan, DiscreteGpu), Class::NvidiaGpu);
        assert_eq!(of("Apple M3", 0, Metal, IntegratedGpu), Class::AppleGpu);
        assert_eq!(of("Apple M3", APPLE, Vulkan, IntegratedGpu), Class::AppleGpu, "through a Vulkan layer");
        assert_eq!(of("AMD Radeon", 0x1002, Vulkan, DiscreteGpu), Class::OtherGpu);
        assert_eq!(of("NVIDIA RTX", 0x1002, Vulkan, DiscreteGpu), Class::Unknown, "name against number");
        assert_eq!(of("Intel Arc", NVIDIA, Vulkan, DiscreteGpu), Class::Unknown);
        assert_eq!(of("llvmpipe", NVIDIA, Vulkan, DiscreteGpu), Class::SoftwareVulkan, "software wins over the number");
        assert_eq!(of("NVIDIA GRID", NVIDIA, Vulkan, VirtualGpu), Class::Unknown);
        for c in [Class::Cpu, Class::SoftwareVulkan, Class::Unknown] {
            assert!(!c.is_gpu(), "{}", c.name());
        }
    }

    #[test]
    fn what_hides_its_device_is_unknown_and_the_rest_is_only_a_report() {
        assert_eq!(classify(DiscreteGpu, &["virtio-gpu venus"]), Kind::Unknown);
        assert_eq!(classify(VirtualGpu, &["GRID T4"]), Kind::Unknown);
        assert_eq!(classify(Other, &["Something"]), Kind::Unknown);
        assert_eq!(classify(DiscreteGpu, &["NVIDIA RTX A6000", "NVIDIA"]), Kind::ReportedHardware);
        assert_eq!(classify(IntegratedGpu, &["Apple M3"]), Kind::ReportedHardware);
    }
}
