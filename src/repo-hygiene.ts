// Rules for what may be tracked in this public repository.

export interface TrackedFile { readonly path: string; readonly bytes: Uint8Array }

export const MAX_TRACKED_BYTES = 512 * 1024;

const FORBIDDEN_PATHS: readonly [RegExp, string][] = [
  [/\.(gguf|ggml|safetensors|ckpt|pth?|onnx|npz|npy|mlmodel|mlpackage|bin)(\.|$)/i, 'model or tensor material'],
  [/(^|\/)(tokenizer(_config)?\.(json|model)|vocab\.(json|txt)|merges\.txt|chat_template\.\w+)$|\.tiktoken$/i, 'tokenizer material'],
  [/\.(zip|tar|tgz|gz|zst|7z|docx|xlsx|pptx|pdf)$/i, 'an archive or office document'],
  [/(^|\/)\.env(\.|$)/, 'an environment file'],
  [/\.(pem|key|p12|pfx)$/i, 'key material'],
  [/^(sceno\.local\.json|\.scratch\/|\.worktrees\/)/, 'local state'],
];

const FORBIDDEN_TEXT: readonly [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/, 'a GitHub token'],
  [/\bhf_[A-Za-z0-9]{30,}/, 'a Hugging Face token'],
  [/\bsk-[A-Za-z0-9_-]{32,}/, 'an API key'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS access key id'],
  [/(?:\/Users|\/home|\b[A-Z]:\\Users)[\\/](?!(?:user|runner|example)\b)[a-z][\w-]*/i, 'a personal home directory'],
];

export function hygieneProblems(files: readonly TrackedFile[]): string[] {
  const problems: string[] = [];
  for (const { path, bytes } of files) {
    for (const [re, what] of FORBIDDEN_PATHS) if (re.test(path)) problems.push(`${path}: looks like ${what}`);
    if (bytes.length > MAX_TRACKED_BYTES) problems.push(`${path}: ${bytes.length} bytes is over the ${MAX_TRACKED_BYTES} byte limit`);
    const text = Buffer.from(bytes).toString('latin1');
    // The match itself is never printed.
    for (const [re, what] of FORBIDDEN_TEXT) if (re.test(text)) problems.push(`${path}: contains what looks like ${what}`);
  }
  return problems;
}
