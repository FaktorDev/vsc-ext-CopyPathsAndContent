import { createHash } from 'node:crypto';
export type Entry = {
    readonly path: string;
    readonly kind: 'directory';
} | {
    readonly path: string;
    readonly kind: 'file';
    readonly sha256: string;
    readonly size: number;
};
export interface Snapshot {
    readonly id: string;
    readonly policy: 'tracking-v1';
    readonly entries: readonly Entry[];
}
export interface Change {
    readonly path: string;
    readonly before: Entry | null;
    readonly after: Entry | null;
}
export interface Checkpoint {
    readonly id: string;
    readonly parentIds: readonly string[];
    readonly snapshotId: string;
    readonly kind: 'initial' | 'manual' | 'patch';
    readonly title: string;
    readonly createdAt: string;
    readonly patchId?: string;
    readonly patchSha256?: string;
}
export interface EditSession {
    readonly id: string;
    readonly baseCheckpointId: string;
    readonly baseSnapshotId: string;
    readonly startedAt: string;
}
export interface HistoryState {
    readonly version: 1;
    readonly revision: number;
    readonly current: string | null;
    readonly ids: readonly string[];
    readonly editSession?: EditSession;
}
export const hash = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');
export const isHash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export const ordinal = (a: string, b: string): number => Buffer.compare(Buffer.from(a), Buffer.from(b));
export function snapshot(entries: Iterable<Entry>): Snapshot {
    const ordered = [...entries].sort((a, b) => ordinal(a.path, b.path));
    const keys = new Set<string>();
    for (const e of ordered) {
        const key = process.platform === 'win32' ? e.path.toLowerCase() : e.path;
        if (keys.has(key))
            throw new Error(`Path collision: ${e.path}`);
        keys.add(key);
    }
    const id = hash(JSON.stringify(['faktor-project-v1', 'tracking-v1', ordered.map(e => e.kind === 'file' ? ['f', e.path, e.size, e.sha256] : ['d', e.path])]));
    return { id, policy: 'tracking-v1', entries: ordered };
}
export function same(a: Entry | null, b: Entry | null): boolean {
    return a === null || b === null ? a === b : a.kind === b.kind && (a.kind === 'directory' || (b.kind === 'file' && a.sha256 === b.sha256 && a.size === b.size));
}
export function compare(a: Snapshot, b: Snapshot): Change[] {
    const x = new Map(a.entries.map(e => [e.path, e])), y = new Map(b.entries.map(e => [e.path, e]));
    return [...new Set([...x.keys(), ...y.keys()])].sort(ordinal).flatMap(path => {
        const before = x.get(path) ?? null, after = y.get(path) ?? null;
        return same(before, after) ? [] : [{ path, before, after }];
    });
}
export function obj(v: unknown): Record<string, unknown> {
    if (typeof v !== 'object' || v === null || Array.isArray(v))
        throw new Error('Expected object');
    return v as Record<string, unknown>;
}
export function str(v: unknown): string {
    if (typeof v !== 'string')
        throw new Error('Expected string');
    return v;
}
export function array(v: unknown): unknown[] {
    if (!Array.isArray(v))
        throw new Error('Expected array');
    return v;
}
export function fields(o: Record<string, unknown>, allowed: readonly string[]): void {
    for (const k of Object.keys(o))
        if (!allowed.includes(k))
            throw new Error(`Unknown field: ${k}`);
}
// Parse strict JSON first; then walk the original token stream to reject duplicate keys.
export function strictJson(raw: string): unknown {
    const text = raw.replace(/^\uFEFF/, '');
    const value: unknown = JSON.parse(text);
    const re = /\s*("(?:[^"\\]|\\[\s\S])*"|[{}\[\],:]|true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;
    const next = (): string => {
        const m = re.exec(text);
        if (!m || m[1] === undefined)
            throw new Error('Invalid JSON token');
        return m[1];
    };
    const walk = (t: string, depth: number): void => {
        if (depth > 64)
            throw new Error('JSON nesting limit');
        if (t === '{') {
            const keys = new Set<string>();
            let k = next();
            if (k === '}')
                return;
            while (true) {
                const key = str(JSON.parse(k));
                if (keys.has(key))
                    throw new Error(`Duplicate JSON field: ${key}`);
                keys.add(key);
                if (next() !== ':')
                    throw new Error('Expected colon');
                walk(next(), depth + 1);
                const end = next();
                if (end === '}')
                    return;
                if (end !== ',')
                    throw new Error('Expected comma');
                k = next();
            }
        }
        else if (t === '[') {
            let n = next();
            if (n === ']')
                return;
            while (true) {
                walk(n, depth + 1);
                n = next();
                if (n === ']')
                    return;
                if (n !== ',')
                    throw new Error('Expected comma');
                n = next();
            }
        }
    };
    walk(next(), 0);
    return value;
}
