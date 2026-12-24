/**
 * What executed a render, judged from what the runtime reported. Every name
 * here is a self-report: a class says what the names mean, not what was proven.
 */
import { matches } from '../../evaluation/contracts/check.ts';

export const DEVICE_CLASSES = ['cpu', 'software-gpu', 'physical-gpu', 'synthetic', 'unavailable', 'unknown'] as const;
export type DeviceClass = (typeof DEVICE_CLASSES)[number];

export interface DeviceReport {
  /** `none`: nothing executed. `mock`: a test double produced the pixels. */
  executed: 'cpu' | 'gpu' | 'mock' | 'none';
  /** For WebGL, WEBGL_debug_renderer_info. null when the runtime did not say. */
  vendor: string | null;
  adapter: string | null;
  driver: string | null;
}

/** Checked before any vendor name: a software adapter often names the hardware vendor whose API it emulates. */
const SOFTWARE = /llvmpipe|lavapipe|softpipe|swrast|\bswr\b|swiftshader|software|\bwarp\b|basic render|reference rasterizer|mesa offscreen/i;
/** AMD's driver package has "Software" in its name and is a hardware driver. */
const DRIVER_PACKAGE = /AMD Software: (Adrenalin|PRO|Cloud) Edition/gi;
/** Processor names. The same vendors make graphics hardware, so the vendor alone proves nothing. */
const PROCESSOR = /\bcpu\b|xeon|epyc|ryzen|threadripper|athlon|opteron|celeron|pentium|\bcore\b.*\b(i[3579]|ultra)\b/i;
const GRAPHICS = /graphics|radeon|geforce|\biris\b|\barc\b|\bgpu\b/i;
const VIRTUAL = /virgl|virtio|vmware|svga3d|parallels|virtualbox|qxl|paravirtual|\bvgpu\b|\bgrid\b/i;
const VENDORS = /nvidia|geforce|quadro|tesla|\bamd\b|radeon|\bati\b|intel|apple|adreno|qualcomm|mali|\barm\b|powervr|imagination/i;

export function classifyDevice(r: DeviceReport): { deviceClass: DeviceClass; reason: string } {
  const is = (deviceClass: DeviceClass, reason: string) => ({ deviceClass, reason });
  if (r.executed === 'none') return is('unavailable', 'nothing executed');
  if (r.executed === 'mock') return is('synthetic', 'a test double produced the pixels');
  if (r.executed === 'cpu') return is('cpu', 'a CPU renderer executed');
  if (r.executed !== 'gpu') return is('unknown', 'the execution kind is not known');
  const names = `${r.vendor ?? ''} ${r.adapter ?? ''} ${r.driver ?? ''}`.replace(DRIVER_PACKAGE, '');
  if (SOFTWARE.test(names)) return is('software-gpu', 'the reported names belong to a software rasterizer');
  if (VIRTUAL.test(names)) return is('unknown', 'a virtual adapter does not say what is behind it');
  if (r.adapter && PROCESSOR.test(r.adapter) && !GRAPHICS.test(r.adapter)) return is('unknown', 'the adapter name is a processor, not graphics hardware');
  if (!r.adapter || !VENDORS.test(`${r.vendor ?? ''} ${r.adapter}`)) return is('unknown', 'no known hardware vendor is named');
  if (!matches(r.driver, /\d/)) return is('unknown', 'the driver version is missing');
  return is('physical-gpu', 'known vendor and driver version, both self-reported');
}
