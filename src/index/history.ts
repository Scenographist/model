import { type GitObjectReader, Refusal } from "../product/index.ts";
import { runGit } from "../product/git-objects.ts";

export interface HistoryScope {
  epoch(): number;
  mayRead(source: { readonly commit: string; readonly path: string }): boolean;
}

export interface HistoryVersion {
  readonly blob: string;
  readonly mode: "100644" | "100755";
}

export interface SourceHistory {
  readonly commit: string;
  readonly path: string;
  readonly changes: readonly {
    readonly commit: string;
    readonly parent: string | null;
    readonly before: HistoryVersion | null;
    readonly after: HistoryVersion | null;
  }[];
  readonly comparisons: number;
  readonly complete: boolean;
}

const MAX_COMPARISONS = 64;

/** Compare one literal path along first-parent ancestry at the authorized revision. */
export function sourceHistory(reader: GitObjectReader, scope: HistoryScope, {
  commit, path, depth = 16,
}: { readonly commit: string; readonly path: string; readonly depth?: number }): SourceHistory {
  if (commit !== reader.commit) throw new Refusal("stale-revision", "the history request belongs to another revision");
  if (!Number.isSafeInteger(depth) || depth < 1 || depth > MAX_COMPARISONS) {
    throw new Refusal("invalid-limit", `history depth must be between 1 and ${MAX_COMPARISONS}`);
  }
  if (/[\0\\]/.test(path) || path.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Refusal("invalid-path", "a literal repository-relative source path is required");
  }

  const epoch = scope.epoch();
  const authorized = (revision: string) => {
    if (scope.epoch() !== epoch || scope.mayRead({ commit: revision, path }) !== true || scope.epoch() !== epoch) {
      throw new Refusal("no-authorised-source", "one or more source revisions are unavailable to this scope");
    }
  };
  authorized(commit);
  const git = (...args: string[]) => runGit(reader.repo, args).toString("utf8");
  const commits = git("rev-list", "--first-parent", `--max-count=${depth + 1}`, commit).trim().split("\n");
  const shallow = git("rev-parse", "--is-shallow-repository").trim() === "true";
  const complete = commits.length <= depth && !shallow;
  const version = (revision: string): HistoryVersion | null => {
    authorized(revision);
    const entry = git("--literal-pathspecs", "ls-tree", "-z", revision, "--", path);
    if (!entry) return null;
    const match = /^(100644|100755) blob ([a-f0-9]{40})\t([^\0]+)\0$/.exec(entry);
    if (!match || match[3] !== path) throw new Refusal("unsupported-source", "the history path is not a regular file");
    return { mode: match[1] as HistoryVersion["mode"], blob: match[2]! };
  };
  const changes: SourceHistory["changes"][number][] = [];
  const comparisons = complete ? commits.length : commits.length - 1;
  let after = version(commit);
  for (let i = 0; i < comparisons; i++) {
    const revision = commits[i]!, parent = commits[i + 1] ?? null;
    const before = parent === null ? null : version(parent);
    if (after?.blob !== before?.blob || after?.mode !== before?.mode) changes.push({ commit: revision, parent, before, after });
    after = before;
  }
  for (const revision of commits) authorized(revision);
  return { commit, path, changes, comparisons, complete };
}
