import { crc32, deflateRawSync, deflateSync } from 'node:zlib';
import { DESTINATION_OF, PolicyEngine, sha256 } from '../../src/policy/index.ts';
import type { AssetFacts, GrantInput, Operation, PolicyEngineOptions, PolicyRequest } from '../../src/policy/index.ts';

export const T0 = Date.UTC(2026, 0, 1);
export const HOUR = 3_600_000;
export const A: string = sha256('asset a');
export const B: string = sha256('asset b');

export interface World {
  readonly engine: PolicyEngine;
  now: number;
  isolation: boolean;
  external: unknown;
}

/** An engine with one human, one service operator and one agent. Every asset and project is made up. */
export function world(options: Partial<PolicyEngineOptions> = {}): World {
  const w = { now: T0, isolation: true, external: false as unknown } as { -readonly [K in keyof World]: World[K] };
  w.engine = new PolicyEngine({
    operators: [{ id: 'human-ana', kind: 'human' }, { id: 'registrar', kind: 'service' }],
    clock: () => w.now,
    isolationAvailable: () => w.isolation,
    externalStop: () => w.external,
    ...options,
  });
  return w;
}

export const facts = (over: Partial<AssetFacts> = {}): AssetFacts => ({
  digest: A, project: 'stage-one', origin: 'synthetic-fixture', classification: ['public'], synthetic: true, inspection: 'clean',
  rights: { purposes: ['retrieval', 'engineering'], expiresAt: T0 + 10 * HOUR }, ...over,
});

export const grant = (over: Partial<GrantInput> = {}): GrantInput => ({
  id: 'grant-one', principal: 'agent-one', project: 'stage-one', purpose: 'engineering',
  operations: ['source-read', 'file-parse', 'model-input', 'tool-exec', 'asset-process', 'worktree-write', 'external-action'],
  tools: ['unit-tests'], writePaths: ['src/'], externalTargets: ['fake/target'], expiresAt: T0 + 2 * HOUR, ...over,
});

export function request(operation: Operation, over: Partial<PolicyRequest> = {}): PolicyRequest {
  return {
    principal: 'agent-one', project: 'stage-one', purpose: 'engineering', operation, destination: DESTINATION_OF[operation], assets: [A], instructionOrigin: 'operator',
    ...(operation === 'tool-exec' ? { tool: 'unit-tests' } : {}),
    ...(operation === 'worktree-write' ? { paths: ['src/a.ts'] } : {}),
    ...(operation === 'external-action' ? { target: 'fake/target' } : {}),
    ...over,
  };
}

export interface ZipEntry {
  readonly name: string;
  readonly data: Uint8Array;
  /** Unix mode, for a symlink or an executable bit. */
  readonly mode?: number;
}

/** A minimal zip writer that can also write what a safe one would not. */
export function zip(entries: readonly ZipEntry[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'latin1');
    const folder = e.name.endsWith('/');
    const packed = folder ? Buffer.alloc(0) : deflateRawSync(e.data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc32(e.data), 14);
    h.writeUInt32LE(packed.length, 18);
    h.writeUInt32LE(e.data.length, 22);
    h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE((3 << 8) | 20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(8, 10);
    h.copy(c, 16, 14, 28);
    c.writeUInt32LE(((e.mode ?? (folder ? 0o040755 : 0o100644)) << 16) >>> 0, 38);
    c.writeUInt32LE(offset, 42);
    local.push(h, name, packed);
    central.push(c, name);
    offset += 30 + name.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, dir, end]);
}

export function png(width = 2, height = 2, tail: Uint8Array = Buffer.alloc(0), pixels?: Buffer, extra: readonly [string, Buffer][] = []): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  const magic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([magic, chunk('IHDR', head), ...extra.map(([type, data]) => chunk(type, data)), chunk('IDAT', deflateSync(pixels ?? Buffer.alloc(Math.min(height * (1 + width), 4096)))), chunk('IEND', Buffer.alloc(0)), tail]);
}
