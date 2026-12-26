// Between an exported file and the parser stands the quarantine of #5: the file
// is opened first inside the strict sandbox, and only a clean verdict lets the
// importer read it. Declared by shape, so this side runs without that module.
import type { SourceEntry } from "./manifest.ts";

export interface Inspection { readonly outcome: "clean" | "refused" | "unavailable"; readonly code: string; /** What the sandbox found it to be. */ readonly format: "text" | "json" | "png" | "zip" | "gzip" | null }
export interface InspectionPort { inspect(source: SourceEntry, bytes: Buffer, project: string): Inspection }
/** Nothing looked at the file. That is never a pass. */
export const noInspection: InspectionPort = { inspect: () => ({ outcome: "unavailable", code: "no-inspection-installed", format: null }) };

interface Look { readonly principal: string; readonly project: string; readonly purpose: "inspection"; readonly operation: "file-parse"; readonly destination: "isolated-process"; readonly assets: readonly string[]; readonly instructionOrigin: "operator" }
interface Decided { readonly allow: boolean }
interface QuarantineLike<D> { put(project: string, name: string, bytes: Uint8Array): string; inspect(decision: D, digest: string): Inspection }

/**
 * `engine` and `quarantine` belong together. An operator has registered each file
 * by its digest before, and granted `file-parse` for inspection. This adapter
 * registers and grants nothing.
 */
export function inspectionFrom<D extends Decided>(engine: { decide(request: Look): D }, quarantine: QuarantineLike<D>, principal: string): InspectionPort {
  return { inspect(source, bytes, project) {
    // Only the last part of the name leaves here, and the quarantine keeps nothing of it but the extension.
    const digest = quarantine.put(project, source.path.slice(source.path.lastIndexOf("/") + 1), bytes);
    const decision = engine.decide({ principal, project, purpose: "inspection", operation: "file-parse", destination: "isolated-process", assets: [digest], instructionOrigin: "operator" });
    // Without permission nobody looked, which says nothing against the file.
    if (!decision.allow) return { outcome: "unavailable", code: "look-not-permitted", format: null };
    const { outcome, code, format } = quarantine.inspect(decision, digest);
    return { outcome, code, format };
  } };
}
