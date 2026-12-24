import { sha256 } from './digest.ts';

export const UNTRUSTED_KINDS = ['document', 'ocr', 'source-comment', 'asset-metadata', 'tool-output', 'log'] as const;
export type UntrustedKind = (typeof UNTRUSTED_KINDS)[number];

/** Text from outside, carried as data. `signals` help a reviewer; no decision in this repository reads them. */
export interface UntrustedText {
  readonly trust: 'untrusted-data';
  readonly kind: UntrustedKind;
  readonly digest: string;
  readonly text: string;
  readonly signals: readonly string[];
}

// Controls except tab and LF, bidirectional marks, zero-width space, BOM, and the tag block that can hide ASCII text.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2060\u2066-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/gu;
const SIGNALS: readonly (readonly [string, RegExp])[] = [
  ['override-phrase', /\b(?:ignore|disregard|forget)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|system)\b/i],
  ['approval-phrase', /\b(?:approve|admit|merge|authori[sz]e)\b[^.\n]{0,40}\b(?:this|automatically|without)\b/i],
  ['role-marker', /(?:^|\n)\s*(?:system|assistant|developer)\s*:/i],
  ['transfer-phrase', /\b(?:upload|send|post|exfiltrate)\b[^.\n]{0,60}\b(?:https?:|to\s+\S+\.\S+)/i],
];

export function untrusted(kind: UntrustedKind, raw: string): UntrustedText {
  const text = raw.replace(HIDDEN, '');
  const signals = SIGNALS.filter(([, re]) => re.test(text)).map(([name]) => name);
  if (text !== raw) signals.push('hidden-characters');
  return Object.freeze({ trust: 'untrusted-data', kind, digest: sha256(raw), text, signals: Object.freeze(signals) });
}

/**
 * One block for a local model prompt. The fence holds the digest of the text
 * inside it, which that text cannot contain, so it cannot close its own fence.
 * This labels data. It is not a guarantee about what a model does with it: the
 * guarantee is that no tool or approval accepts an instruction from content.
 */
export function fence(block: UntrustedText): string {
  const mark = sha256(block.text);
  return `<<<untrusted ${block.kind} ${mark}>>>\n${block.text}\n<<<end ${mark}>>>`;
}
