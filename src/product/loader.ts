/**
 * Runs product modules straight from pinned Git blobs.
 *
 * The product's own validators and graph builder are the authority, so the
 * model executes them and does not copy them. Source comes from a
 * GitObjectReader; the module URL points into a virtual directory that is
 * never created. Packages resolve from this workspace's lockfile. Built-ins
 * are limited to the list the caller allows.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { Refusal } from "./errors.ts";
import type { GitObjectReader } from "./git-objects.ts";

const PREFIX = "file:///scenographist-product.invalid/";
interface Root { readonly reader: GitObjectReader; readonly allow: ReadonlySet<string>; readonly standIns: Readonly<Record<string, string>>; readonly files?: { readonly under: string; readonly url: string } }
const readers = new Map<string, Root>();
const EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".mjs", ".js", "/index.ts", "/index.tsx", "/index.js"];

function locate(url: string): { id: string; path: string } | null {
  if (!url.startsWith(PREFIX)) return null;
  const rest = decodeURIComponent(new URL(url).pathname.slice(new URL(PREFIX).pathname.length));
  const cut = rest.indexOf("/");
  return cut < 0 ? null : { id: rest.slice(0, cut), path: rest.slice(cut + 1) };
}

let installed = false;
function install(): void {
  if (installed) return;
  installed = true;
  registerHooks({
    resolve(specifier, context, next) {
      if (locate(specifier)) return { url: specifier, shortCircuit: true };
      const from = context.parentURL ? locate(context.parentURL) : null;
      if (!from) return next(specifier, context);
      const root = readers.get(from.id)!;
      let base: string | null = null;
      if (specifier.startsWith(".")) base = posix.join(posix.dirname(from.path), specifier);
      else if (specifier.startsWith("@shared/")) base = `shared/${specifier.slice(8)}`;
      if (base === null) {
        if (Object.hasOwn(root.standIns, specifier)) return { url: `data:text/javascript,${encodeURIComponent(root.standIns[specifier]!)}`, shortCircuit: true };
        const builtin = specifier.startsWith("node:");
        if (!root.allow.has(specifier)) throw new Refusal(builtin ? "builtin-denied" : "package-denied", `${from.path} imports ${specifier}, which this load does not allow`);
        return next(specifier, { ...context, parentURL: import.meta.url });
      }
      const stem = base.replace(/\.(js|mjs)$/, "");
      const hit = [...EXTENSIONS.map((e) => base + e), `${stem}.ts`, `${stem}.tsx`].find((p) => root.reader.has(p));
      if (!hit) throw new Refusal("missing-path", `${from.path} imports ${specifier}, which is not tracked`, { from: from.path, specifier });
      return { url: `${PREFIX}${from.id}/${encodeURI(hit)}`, shortCircuit: true };
    },
    load(url, context, next) {
      const at = locate(url);
      if (!at) return next(url, context);
      const { reader, files } = readers.get(at.id)!;
      const text = reader.text(at.path);
      if (at.path.endsWith(".json")) return { format: "module", source: `export default ${text}`, shortCircuit: true };
      const source = /\.(ts|tsx|mts)$/.test(at.path)
        ? ts.transpileModule(text, {
            fileName: at.path,
            compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX },
          }).outputText
        : text;
      const own = files && posix.dirname(at.path) === files.under;
      return { format: "module", source: own ? source.replaceAll("import.meta.url", JSON.stringify(files.url + posix.basename(at.path))) : source, shortCircuit: true };
    },
  });
}

export interface ProductModules {
  /** Import one tracked module. Repeated imports share state, as in the product. */
  load<T = Record<string, unknown>>(path: string): Promise<T>;
}
let count = 0;
/** Packages the shared scene contracts use. */
export const SCENE_PACKAGES = ["zod", "polygon-clipping"] as const;
/** What the product's graph builder uses: Git and Python child processes, no network module. */
export const GRAPH_PACKAGES = ["typescript", "node:child_process", "node:crypto", "node:path"] as const;

/** What the product's evidence joiner adds: temporary snapshots and its own files. Still no network module. */
export const EVIDENCE_PACKAGES = [...GRAPH_PACKAGES, "node:fs", "node:os", "node:url", "node:util"] as const;

/**
 * Some product tools read their own source through `import.meta.url`. For
 * those, verified copies of one tracked directory are written to a private
 * temporary directory that is removed when the process exits.
 */
function writeOwnFiles(reader: GitObjectReader, under: string): NonNullable<Root["files"]> {
  const dir = mkdtempSync(join(tmpdir(), "sceno-product-tool-"));
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  for (const e of reader.entries)
    if (posix.dirname(e.path) === under && /\.(ts|mjs)$/.test(e.path)) writeFileSync(join(dir, posix.basename(e.path)), reader.read(e.path), { flag: "wx", mode: 0o600 });
  return { under, url: `${pathToFileURL(dir).href}/` };
}

/**
 * Each call gets its own module instances, so registries are never shared between revisions.
 * `standIns` is source for a module that exists only on the platform, such as `cloudflare:workers`.
 */
export function productModules(reader: GitObjectReader, allow: Iterable<string>, ownFiles?: string, standIns: Readonly<Record<string, string>> = {}): ProductModules {
  install();
  const id = `${reader.commit}-${count++}`;
  readers.set(id, { reader, allow: new Set(allow), standIns, ...(ownFiles ? { files: writeOwnFiles(reader, ownFiles) } : {}) });
  return {
    load<T>(path: string): Promise<T> {
      if (!reader.has(path)) throw new Refusal("missing-path", `${path} is not tracked at ${reader.commit}`, { path });
      return import(`${PREFIX}${id}/${encodeURI(path)}`) as Promise<T>;
    },
  };
}
