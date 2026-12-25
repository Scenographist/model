/**
 * Limits on files from outside. A reader answers with a record of finite numbers
 * or with a `Refusal`: never with a crash, a hang or NaN.
 */
import { Refusal } from '../core/refusal.ts';

export const MAX_FILE_BYTES = 64 * 1024 * 1024;
/** Points, faces or channels one file may expand to. A small file can refer to the same data many times. */
export const MAX_VALUES = 2_000_000;
/** Lines or words of one text file. Each costs far more memory than its bytes. */
export const MAX_WORDS = 8_000_000;

export class Budget {
  #left: number; readonly #code: string;
  constructor(code: string, left = MAX_VALUES) { this.#code = code; this.#left = left; }
  take(n: number, what: string): void {
    if (!Number.isInteger(n) || n < 0) throw new Refusal(this.#code, `${what}: ${n} is not a count`);
    if ((this.#left -= n) < 0) throw new Refusal(this.#code, `${what}: the file expands to more than this reader takes`);
  }
}

const finite = (v: unknown, at: string, code: string): void => {
  if (typeof v === 'number' && !Number.isFinite(v)) throw new Refusal(code, `${at} is not a finite number`);
  if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) finite(x, `${at}.${k}`, code);
};
/** Runs one reader. A structure it did not expect is damage in the file, so it is refused with the reader's code. The first error stays in `cause`, because it can also be a fault of the reader. */
export function bounded<T>(code: string, size: number, read: () => T): T {
  if (size > MAX_FILE_BYTES) throw new Refusal(code, `${size} bytes is more than ${MAX_FILE_BYTES}`);
  try {
    const out = read();
    finite(out, 'file', code);
    return out;
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) throw Object.assign(new Refusal(code, `the structure is not what the format says: ${error.message}`), { cause: error });
    throw error;
  }
}
