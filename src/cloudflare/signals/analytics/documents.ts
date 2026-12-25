// The GraphQL documents that metrics.query may send. There are no others, and
// a caller chooses among them by series and resolution. The scope and the
// window go in as variables. contracts/…/documents.v1.json repeats every text
// and digest, so a change here shows up in review.
import { sha256 } from '../../../core/digest.ts';

export const RESOLUTIONS = { minute: 60_000, hour: 3_600_000 } as const;
export type Resolution = keyof typeof RESOLUTIONS;
/** What a document asks for. One document can serve several series. */
export const FAMILIES = ['worker-requests', 'worker-cpu', 'worker-outcomes', 'http-status', 'security-actions'] as const;
export type Family = (typeof FAMILIES)[number];

/** Rows in one answer. With this many, the end may be missing. */
export const ROW_LIMIT = 5000;
const TIME = { minute: 'datetimeMinute', hour: 'datetimeHour' } as const satisfies Record<Resolution, string>;

interface Source { readonly side: 'accounts' | 'zones'; readonly dataset: string; readonly filter: string; readonly select: string; readonly dimensions: readonly string[]; /** Leaf fields, for the dataset's own limit. */ readonly fields: number; /** One step can have several rows, which are added up. */ readonly grouped: boolean }
const worker = { side: 'accounts', dataset: 'workersInvocationsAdaptive', filter: 'scriptName: $scriptName, ' } as const;
export const SOURCES: Readonly<Record<Family, Source>> = {
  'worker-requests': { ...worker, select: 'sum { requests errors }', dimensions: ['scriptName'], fields: 4, grouped: false },
  'worker-cpu': { ...worker, select: 'sum { requests } quantiles { cpuTimeP50 cpuTimeP99 }', dimensions: ['scriptName'], fields: 5, grouped: false },
  'worker-outcomes': { ...worker, select: 'sum { requests }', dimensions: ['scriptName', 'status'], fields: 4, grouped: true },
  // Only what visitors asked for, not what Workers fetched on their behalf.
  'http-status': { side: 'zones', dataset: 'httpRequestsAdaptiveGroups', filter: 'requestSource: "eyeball", ', select: 'count avg { sampleInterval }', dimensions: ['edgeResponseStatus'], fields: 4, grouped: true },
  'security-actions': { side: 'zones', dataset: 'firewallEventsAdaptiveGroups', filter: '', select: 'count avg { sampleInterval }', dimensions: ['action'], fields: 4, grouped: true },
};
export const timeOf = (resolution: Resolution): string => TIME[resolution];

export interface Document { readonly id: string; readonly dataset: string; readonly text: string; readonly sha256: string }
const document = (id: string, dataset: string, text: string): Document => Object.freeze({ id, dataset, text, sha256: sha256(text) });
const scope = { accounts: 'accounts(filter: { accountTag: $accountTag })', zones: 'zones(filter: { zoneTag: $zoneTag })' } as const;
const tag = { accounts: '$accountTag: string!', zones: '$zoneTag: string!' } as const;

/** The window is half open, so that two windows that touch share no row. */
const rowsOf = (family: Family, resolution: Resolution): Document => {
  const s = SOURCES[family];
  const name = s.side === 'accounts' ? ', $scriptName: string!' : '';
  return document(`${family}-by-${resolution}`, s.dataset, [
    `query Rows(${tag[s.side]}${name}, $from: Time!, $to: Time!) {`, '  viewer {', `    ${scope[s.side]} {`,
    `      ${s.dataset}(limit: ${ROW_LIMIT}, orderBy: [${TIME[resolution]}_ASC], filter: { ${s.filter}datetime_geq: $from, datetime_lt: $to }) {`,
    `        ${s.select}`, `        dimensions { ${[TIME[resolution], ...s.dimensions].join(' ')} }`, '      }', '    }', '  }', '}', '',
  ].join('\n'));
};
const limitsOf = (family: Family): Document => {
  const s = SOURCES[family];
  return document(`${family}-limits`, s.dataset, [
    `query Limits(${tag[s.side]}) {`, '  viewer {', `    ${scope[s.side]} {`, `      settings { ${s.dataset} { enabled maxDuration maxNumberOfFields maxPageSize notOlderThan } }`, '    }', '  }', '}', '',
  ].join('\n'));
};
export const DOCUMENTS: Readonly<Record<Family, Readonly<Record<Resolution | 'limits', Document>>>> = Object.freeze(Object.fromEntries(
  FAMILIES.map((f) => [f, Object.freeze({ minute: rowsOf(f, 'minute'), hour: rowsOf(f, 'hour'), limits: limitsOf(f) })]),
) as Record<Family, Record<Resolution | 'limits', Document>>);
export const allDocuments = (): readonly Document[] => FAMILIES.flatMap((f) => [DOCUMENTS[f].limits, DOCUMENTS[f].minute, DOCUMENTS[f].hour]);
