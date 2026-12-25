/** One JSON message per line, with a bound on how much is held. */
export const MAX_LINE_BYTES = 131_072;
export type Frame = { readonly ok: true; readonly message: unknown } | { readonly ok: false; readonly problem: 'too-long' | 'not-utf8' | 'not-json' };

export class LineReader {
  readonly #max: number;
  #parts: Uint8Array[] = [];
  #held = 0;
  #skipping = false;
  constructor(max: number = MAX_LINE_BYTES) { this.#max = max; }

  push(chunk: Uint8Array): Frame[] {
    const out: Frame[] = [];
    let from = 0;
    for (let nl = chunk.indexOf(10); nl !== -1; nl = chunk.indexOf(10, from)) {
      this.#take(chunk.subarray(from, nl), out);
      from = nl + 1;
      if (!this.#skipping) this.#finish(out);
      this.#skipping = false;
    }
    this.#take(chunk.subarray(from), out);
    return out;
  }
  /** A last line without a newline was cut off, so it is dropped. True if there was one. */
  end(): boolean { const cut = this.#held > 0; this.#parts = []; this.#held = 0; return cut; }
  get held(): number { return this.#held; }

  #take(part: Uint8Array, out: Frame[]): void {
    if (this.#skipping || !part.length) return;
    if (this.#held + part.length > this.#max) { this.#parts = []; this.#held = 0; this.#skipping = true; out.push({ ok: false, problem: 'too-long' }); return; }
    this.#parts.push(part.slice()); this.#held += part.length;
  }
  #finish(out: Frame[]): void {
    const line = Buffer.concat(this.#parts);
    this.#parts = []; this.#held = 0;
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(line); } catch { out.push({ ok: false, problem: 'not-utf8' }); return; }
    if (!text.trim()) return;
    try { out.push({ ok: true, message: JSON.parse(text) as unknown }); } catch { out.push({ ok: false, problem: 'not-json' }); }
  }
}
/** JSON escapes line breaks inside strings, so one message is always one line. */
export const frame = (message: unknown): string => `${JSON.stringify(message)}\n`;
