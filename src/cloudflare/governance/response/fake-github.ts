import type { Packet } from './contract.ts';
import type { GitHubPort } from './workflow.ts';

/** GitHub in memory. It can lose an answer after it did the work, or fail before. */
export class FakeGitHub implements GitHubPort {
  readonly items: { number: number; kind: 'issue' | 'pull'; marker: string; title: string; body: string }[] = [];
  readonly calls: string[] = [];
  #next: 'lose-answer' | 'fail' | null = null;
  failNext(how: 'lose-answer' | 'fail'): void { this.#next = how; }
  search(marker: string) { this.calls.push('search'); return Promise.resolve(this.items.filter((i) => i.marker === marker).map(({ number, kind, marker: m }) => ({ number, kind, marker: m }))); }
  createIssue(p: Packet['issue'], marker: string) { return this.#create('issue', p.title, p.body, marker); }
  createDraft(p: NonNullable<Packet['draftPr']>, marker: string) { return this.#create('pull', p.title, p.body, marker); }
  async #create(kind: 'issue' | 'pull', title: string, body: string, marker: string): Promise<number> {
    this.calls.push(`create ${kind}`); const how = this.#next; this.#next = null;
    if (how === 'fail') throw new Error('no answer');
    const number = this.items.length + 1; this.items.push({ number, kind, marker, title, body });
    if (how === 'lose-answer') throw new Error('no answer');
    return number;
  }
}
