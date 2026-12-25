import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GitObjectReader, readLock, type ProductLock } from "../../src/product/index.ts";

export const lock: ProductLock = readLock(new URL("../../contracts/product-lock.json", import.meta.url));
/** The read-only product checkout. Tests that need it report "blocked" and never pass without it. */
export const productRepo = process.env.SCENO_PRODUCT_PATH ?? "";
export const needsProduct = productRepo && existsSync(productRepo) ? {} : { skip: "blocked: set SCENO_PRODUCT_PATH to a product checkout at the locked revision" };
let shared: GitObjectReader | undefined;
/** Reads the locked commit's objects; checkout state is tested separately. */
export const product = (): GitObjectReader => (shared ??= new GitObjectReader(productRepo, lock.commit));

const env = {
  PATH: process.env.PATH, HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
};
/** A small synthetic repository with fixed dates, so commit ids repeat. */
export class SyntheticRepo {
  readonly dir = mkdtempSync(join(tmpdir(), "sceno-model-"));
  constructor() { this.git("init", "-q", "-b", "main"); }
  git(...args: string[]): string {
    return execFileSync("git", ["-C", this.dir, "-c", "commit.gpgsign=false", ...args], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  }
  write(files: Record<string, string | null>): void {
    for (const [path, text] of Object.entries(files)) {
      const full = join(this.dir, path);
      if (text === null) { rmSync(full); continue; }
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    }
  }
  commit(files: Record<string, string | null>, message = "fixture"): string {
    this.write(files);
    this.git("add", "-A");
    this.git("commit", "-q", "--allow-empty", "-m", message);
    return this.git("rev-parse", "HEAD");
  }
  reader(commit: string): GitObjectReader { return new GitObjectReader(this.dir, commit); }
  remove(): void { rmSync(this.dir, { recursive: true, force: true }); }
}
