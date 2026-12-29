/** A test reporter that writes one JSON line for each skipped or unfinished (todo) test, with its file, one for each that failed or was cut off, and one with the totals. */
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url)), at = (file) => (file ? relative(root, file) : null);
export default async function* (source) {
  let totals = null;
  for await (const { type, data } of source) {
    if ((type === 'test:pass' || type === 'test:fail') && (data.skip !== undefined || data.todo !== undefined)) yield `${JSON.stringify({ test: data.name, file: at(data.file), reason: typeof data.skip === 'string' ? data.skip : typeof data.todo === 'string' ? `todo: ${data.todo}` : data.skip === undefined ? 'todo' : '', group: data.details?.type === 'suite' })}\n`;
    // A parent that fails only because of a test inside it says nothing new.
    if (type === 'test:fail' && data.skip === undefined && data.todo === undefined && data.details?.error?.failureType !== 'subtestsFailed') yield `${JSON.stringify({ failed: data.name, file: at(data.file), why: String(data.details?.error?.cause?.message ?? data.details?.error?.message ?? '').split('\n')[0].slice(0, 200) })}\n`;
    if (type === 'test:summary' && !data.file) totals = data.counts;
  }
  yield `${JSON.stringify({ totals })}\n`;
}
