// Ranks declarations for a question in ordinary words. Plain BM25 over the text
// of a declaration fails there: the question says "lamp" and the code "fixture",
// and one mention in a long function counts as much as the function's own name.
// So the parts of a declaration are weighed apart, a word also matches its near
// synonyms for less, and a declaration gains from good ones that use it.
//
// It holds no model. Like every index it sees only the chunks it is given.
import type { Chunk } from "./corpus.ts";
import { EVERYDAY_WORDS, IDEAS } from "./glossary.ts";

/** Weights and length corrections of the parts. Chosen on the development half of the question set, see docs/retrieval.md. */
const PARTS = [
  { part: "name", weight: 2, length: 0.3 }, { part: "path", weight: 2, length: 0.3 }, { part: "note", weight: 5, length: 0.5 },
  { part: "comments", weight: 3, length: 0.6 }, { part: "text", weight: 1, length: 0.75 }, { part: "header", weight: 1, length: 0.5 },
] as const;
const K1 = 1.2, SYNONYM = 0.6, MINOR = 0.8, SAME_FILE = 0.9, LINK = 0.2, LINK_FROM = 15, MANY_USERS = 12, DEPTH = 200;
/** Kinds that often carry data, though a constant can hold a function too. The question is more often about what something does. */
const MINOR_KINDS = new Set(["variable", "interface", "type", "column", "index", "schema"]);
const STOP = new Set(("a an and are as at be by do does for from how in is it of on or that the this to was what when where which who why with " +
  "we our i my you there if can not no but so any has have had get gets than then they them their its into after before still while about one some would should").split(" "));

export function tokens(text: string): string[] {
  const parted = text.normalize("NFKC").replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2").replace(/[_$/.#-]+/g, " ").toLowerCase();
  return (parted.match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 1 && !STOP.has(w));
}
const ENDINGS: readonly (readonly [RegExp, string])[] = [
  [/ies$/, "y"], [/(ss|x|ch|sh)es$/, "$1"], [/([^su])s$/, "$1"], [/(\w{3,})ing$/, "$1"], [/(\w{3,})ed$/, "$1"], [/(\w{4,})(ation|ition)$/, "$1"],
  [/(\w{4,})(ment|ness)$/, "$1"], [/(\w{4,})(er|or)$/, "$1"], [/(\w{3,})e$/, "$1"], [/(\w{3,})ly$/, "$1"], [/([bdgklmnprt])\1$/, "$1"],
];
/** Longer runs of letters are data, and the endings take quadratic time on them. */
const LONGEST = 40;
/** A rough stem. It only has to be the same for forms of one word. */
export const stem = (word: string): string => word.length > LONGEST ? word : ENDINGS.reduce((w, [ending, to]) => w.replace(ending, to), word);

const SYNONYMS = new Map<string, Set<string>>();
for (const idea of IDEAS) {
  const stems = idea.map(stem);
  for (const a of stems) for (const b of stems) if (a !== b) SYNONYMS.set(a, (SYNONYMS.get(a) ?? new Set()).add(b));
}

/** Words of any story. That the code never says "yesterday" or "somebody" tells nothing about what it can answer. */
const EVERYDAY = new Set(EVERYDAY_WORDS.flatMap((w) => [w, stem(w)]));
/** Least share of the question, by weight, that one of the first declarations must hold; more when a word of it is written nowhere. */
const HELD = 0.25, HELD_WITH_GAP = 0.55;
/** Names such as PayPal or SAML, in lower case. Taken apart they would match other words. */
const properNames = (text: string): string[] => [...new Set((text.match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length <= LONGEST && /^\p{Lu}\p{Ll}+\p{Lu}/u.test(w)).map((w) => w.toLowerCase()))];

const COMMENT = /^\s*(?:\/\/|\/\*|\*|--)|\/\/ /;
const comments = (text: string): string => text.split("\n").filter((l) => COMMENT.test(l)).map((l) => l.replace(/^.*?(?:\/\/|\*|--)/, "")).join(" ");

interface Row { readonly id: string; readonly file: string; readonly minor: boolean; readonly length: readonly number[]; readonly links: readonly number[] }
interface Posting { readonly row: number; readonly counts: readonly number[] }

export class CodeIndex {
  readonly #rows: Row[];
  readonly #postings = new Map<string, Posting[]>();
  readonly #average: number[];
  readonly #place = new Map<string, number>();
  /** Every word as it is written, not taken apart. */
  readonly #written = new Set<string>();

  constructor(chunks: readonly Chunk[]) {
    const sorted = [...chunks].sort((a, b) => (a.id < b.id ? -1 : 1));
    const byName = new Map<string, number[]>();
    sorted.forEach((c, i) => { const name = c.keys[0] as string; byName.set(name, [...(byName.get(name) ?? []), i]); });
    // Only a name that one declaration has says which one is meant.
    const uses = sorted.map((c, i) => [...new Set(c.text.match(/[A-Za-z_$][\w$]{3,}/g))].flatMap((w) => { const all = byName.get(w); return all?.length === 1 && all[0] !== i ? all : []; }));
    const users: number[][] = sorted.map(() => []);
    uses.forEach((list, i) => list.forEach((j) => (users[j] as number[]).push(i)));
    sorted.forEach((c, i) => {
      this.#place.set(c.id, i);
      for (const w of `${c.text}\n${c.context?.note ?? ""}\n${c.context?.header ?? ""}\n${c.locator.source}`.match(/[\p{L}\p{N}]+/gu) ?? []) this.#written.add(w.toLowerCase());
    });
    this.#rows = sorted.map((c, i) => {
      const file = c.locator.source, name = c.keys[0] as string, stemless = file.replace(/\.\w+$/, "");
      const parts = [name, stemless, c.context?.note ?? "", comments(c.text), c.text, `${c.context?.header ?? ""} ${file}`].map((t) => tokens(t).map(stem));
      const counts = new Map<string, number[]>();
      parts.forEach((words, p) => { for (const w of words) { const n = counts.get(w) ?? PARTS.map(() => 0); n[p] = (n[p] as number) + 1; counts.set(w, n); } });
      for (const [w, n] of counts) { const list = this.#postings.get(w); if (list) list.push({ row: i, counts: n }); else this.#postings.set(w, [{ row: i, counts: n }]); }
      // What half the code uses says nothing about any of its users.
      const many = users[i] as number[];
      return { id: c.id, file, minor: MINOR_KINDS.has(c.context?.kind ?? ""), length: parts.map((w) => w.length), links: [...uses[i] as number[], ...(many.length <= MANY_USERS ? many : [])] };
    });
    this.#average = PARTS.map((_, p) => Math.max(1, this.#rows.reduce((sum, r) => sum + (r.length[p] as number), 0) / Math.max(1, this.#rows.length)));
  }

  #idf(word: string): number { const n = this.#postings.get(word)?.length ?? 0; return Math.log(1 + (this.#rows.length - n + 0.5) / (n + 0.5)); }

  /**
   * Whether the first declarations hold enough of the question to answer from. A
   * hit is a place to read. It is no proof that anything there answers, so this
   * asks what is missing: a thing that no readable declaration ever mentions, or
   * a question whose words no single one of the first holds together. "Enough"
   * only means that reading on makes sense; the answer still has to quote.
   */
  sufficient(query: string, ids: readonly string[]): boolean {
    const asked = [...new Set(tokens(query).slice(0, 256).map(stem))].filter((t) => !EVERYDAY.has(t)).slice(0, 64);
    const sources = (term: string) => [[term, 1] as const, ...[...SYNONYMS.get(term) ?? []].map((w) => [w, SYNONYM] as const)].filter(([w]) => this.#postings.has(w));
    const unknown = asked.filter((t) => !sources(t).length).length + properNames(query).filter((n) => !this.#written.has(n)).length;
    if (!asked.length || unknown > 1) return false;
    const total = asked.reduce((sum, t) => sum + this.#idf(t), 0), held = new Map<number, number>(ids.map((id) => [this.#place.get(id) ?? -1, 0]));
    for (const t of asked) {
      const best = new Map<number, number>();
      for (const [word, worth] of sources(t)) for (const { row } of this.#postings.get(word) as Posting[]) if (held.has(row)) best.set(row, Math.max(best.get(row) ?? 0, worth));
      for (const [row, worth] of best) held.set(row, (held.get(row) as number) + worth * this.#idf(t));
    }
    return Math.max(0, ...held.values()) >= (unknown ? HELD_WITH_GAP : HELD) * total;
  }

  /** Chunk IDs, best first. Nothing when even the best holds less than `minimumSupport` of what the words of the question could give. */
  search(query: string, limit: number, minimumSupport: number): string[] {
    const terms = [...new Set(tokens(query).slice(0, 256).map(stem))].slice(0, 64);
    const score = new Map<number, number>();
    for (const term of terms) {
      // The best of a word and its synonyms counts, not their sum: they are one thing that was asked for.
      const best = new Map<number, number>();
      for (const [word, worth] of [[term, 1] as const, ...[...SYNONYMS.get(term) ?? []].map((w) => [w, SYNONYM] as const)]) {
        const idf = this.#idf(word);
        for (const { row, counts } of this.#postings.get(word) ?? []) {
          const { length } = this.#rows[row] as Row;
          const tf = PARTS.reduce((sum, p, i) => sum + (counts[i] ? (p.weight * (counts[i] as number)) / (1 - p.length + (p.length * (length[i] as number)) / (this.#average[i] as number)) : 0), 0);
          best.set(row, Math.max(best.get(row) ?? 0, (worth * idf * tf) / (K1 + tf)));
        }
      }
      for (const [row, s] of best) score.set(row, (score.get(row) ?? 0) + s);
    }
    const order = (m: Map<number, number>) => [...m].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const first = order(new Map([...score].map(([i, s]) => [i, s * ((this.#rows[i] as Row).minor ? MINOR : 1)]))).slice(0, DEPTH);
    const possible = terms.reduce((sum, t) => sum + this.#idf(t), 0);
    if (!first.length || (first[0] as [number, number])[1] < minimumSupport * possible) return [];
    const linked = new Map(first);
    for (const [i, s] of first.slice(0, LINK_FROM)) {
      const { links } = this.#rows[i] as Row;
      for (const j of links) linked.set(j, (linked.get(j) ?? 0) + (LINK * s) / Math.sqrt(1 + links.length));
    }
    // One file must not fill the page.
    const seen = new Map<string, number>(), out = new Map<number, number>();
    for (const [i, s] of order(linked)) { const { file } = this.#rows[i] as Row, n = seen.get(file) ?? 0; seen.set(file, n + 1); out.set(i, s * SAME_FILE ** n); }
    return order(out).slice(0, limit).map(([i]) => (this.#rows[i] as Row).id);
  }
}
