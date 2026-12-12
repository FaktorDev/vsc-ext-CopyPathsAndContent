import { Entry, Change, Snapshot, compare, snapshot, hash, isHash, strictJson, obj, str, array, fields } from './model';
import { BlobStore, Workspace, validPath, excluded } from './filesystem';
export type Content = {
    content: string;
} | {
    lines: readonly string[];
    finalNewline: boolean;
} | {
    contentFile: string;
};
export type Operation = {
    op: 'create';
    path: string;
    source: Content;
} | {
    op: 'write' | 'insertBefore' | 'insertAfter';
    path: string;
    source: Content;
    anchor?: string;
    expectedSha256?: string;
} | {
    op: 'replace';
    path: string;
    find: string;
    replace: string;
    expectedCount: number;
    expectedSha256?: string;
} | {
    op: 'delete';
    path: string;
    expectedSha256?: string;
} | {
    op: 'copy' | 'rename';
    from: string;
    to: string;
    expectedSha256?: string;
} | {
    op: 'createDirectory';
    path: string;
};
export interface Patch {
    id: string;
    title: string;
    baseProjectSha256?: string;
    ops: Operation[];
}
export interface Plan {
    patch: Patch;
    patchSha256: string;
    planSha256: string;
    before: Snapshot;
    after: Snapshot;
    changes: Change[];
}
const MAX = 8 * 1024 * 1024;
const normalize = (s: string): string => s.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
export function decode(bytes: Uint8Array): {
    text: string;
    bom: boolean;
    eol: 'LF' | 'CRLF' | 'mixed';
} {
    const bom = bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191;
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bom ? bytes.subarray(3) : bytes);
    if (text.includes('\0'))
        throw new Error('Binary file');
    const crlf = text.includes('\r\n'), rest = text.replace(/\r\n/g, '');
    return { text, bom, eol: rest.includes('\r') || (crlf && rest.includes('\n')) ? 'mixed' : crlf ? 'CRLF' : 'LF' };
}
function encode(text: string, old?: ReturnType<typeof decode>): Buffer {
    if (old?.eol === 'mixed')
        throw new Error('Mixed line endings');
    if (text.includes('\0') || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text))
        throw new Error('Invalid text');
    const b = Buffer.from(normalize(text).replace(/\n/g, old?.eol === 'CRLF' ? '\r\n' : '\n'));
    return old?.bom ? Buffer.concat([Buffer.from([239, 187, 191]), b]) : b;
}
function sha(v: unknown): string | undefined {
    if (v === undefined)
        return undefined;
    const h = str(v).toLowerCase();
    if (!isHash(h))
        throw new Error('Invalid SHA-256');
    return h;
}
function rel(v: unknown): string {
    const p = str(v);
    validPath(p);
    if (excluded(p))
        throw new Error(`Excluded path: ${p}`);
    return p;
}
const contentKeys = ['content', 'lines', 'contentFile', 'finalNewline'];
function source(o: Record<string, unknown>): Content {
    const keys = contentKeys.slice(0, 3).filter(k => Object.hasOwn(o, k));
    if (keys.length !== 1)
        throw new Error('Specify exactly one content source');
    if (keys[0] !== 'lines' && Object.hasOwn(o, 'finalNewline'))
        throw new Error('finalNewline only for lines');
    if (keys[0] === 'content')
        return { content: str(o.content) };
    if (keys[0] === 'lines') {
        const lines = array(o.lines).map(str);
        if (lines.some(s => /[\r\n]/.test(s)))
            throw new Error('lines must not contain line breaks');
        if (o.finalNewline !== undefined && typeof o.finalNewline !== 'boolean')
            throw new Error('Invalid finalNewline');
        return { lines, finalNewline: o.finalNewline !== false };
    }
    const p = str(o.contentFile);
    validPath(p);
    if (!p.startsWith('files/'))
        throw new Error('contentFile must start with files/');
    return { contentFile: p };
}
export function parsePatch(raw: string): Patch {
    if (Buffer.byteLength(raw) > 16 * 1024 * 1024)
        throw new Error('Patch too large');
    const p = obj(strictJson(raw));
    fields(p, ['version', 'type', 'id', 'title', 'description', 'baseProjectSha256', 'ops']);
    if (p.version !== 1 || p.type !== 'patch')
        throw new Error('Expected Patch v1');
    const id = str(p.id), title = str(p.title);
    if (!id.trim() || !title.trim())
        throw new Error('Empty patch id/title');
    if (p.description !== undefined)
        str(p.description);
    const base = sha(p.baseProjectSha256), ops = array(p.ops);
    if (!ops.length || ops.length > 1000)
        throw new Error('Expected 1–1000 operations');
    return { id, title, ...(base ? { baseProjectSha256: base } : {}), ops: ops.map((v): Operation => {
            const o = obj(v), op = str(o.op);
            const expected = sha(o.expectedSha256);
            const h = expected ? { expectedSha256: expected } : {};
            switch (op) {
                case 'copy':
                case 'rename':
                    fields(o, ['op', 'from', 'to', 'expectedSha256']);
                    return { op, from: rel(o.from), to: rel(o.to), ...h };
                case 'create':
                    fields(o, ['op', 'path', ...contentKeys]);
                    return { op, path: rel(o.path), source: source(o) };
                case 'write':
                case 'insertBefore':
                case 'insertAfter':
                    fields(o, ['op', 'path', 'expectedSha256', ...(op === 'write' ? [] : ['anchor']), ...contentKeys]);
                    return { op, path: rel(o.path), source: source(o), ...h, ...(op === 'write' ? {} : { anchor: str(o.anchor) }) };
                case 'replace': {
                    fields(o, ['op', 'path', 'find', 'replace', 'expectedCount', 'expectedSha256']);
                    const n = o.expectedCount ?? 1;
                    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1)
                        throw new Error('Invalid expectedCount');
                    return { op, path: rel(o.path), find: str(o.find), replace: str(o.replace), expectedCount: n, ...h };
                }
                case 'delete':
                    fields(o, ['op', 'path', 'expectedSha256']);
                    return { op, path: rel(o.path), ...h };
                case 'createDirectory':
                    fields(o, ['op', 'path']);
                    return { op, path: rel(o.path) };
                default: throw new Error(`Unsupported operation: ${op}`);
            }
        }) };
}
export type PayloadSource = (relativePath: string) => Promise<Uint8Array>;
// Same R02 patch identity, usable without executing a stale plan.
export async function patchIdentity(ws: Workspace, raw: string, payload?:PayloadSource):Promise<string> {
    const hashes:string[]=[];
    for(const op of parsePatch(raw).ops) if('source' in op && 'contentFile' in op.source) {
        const p=op.source.contentFile;
        const b=payload?await payload(p):await (async()=>{const fs=await import('node:fs/promises');const file=await ws.internal(p);if((await fs.stat(file)).size>MAX)throw new Error('Payload exceeds 8 MiB');return fs.readFile(file);})();
        if(b.length>MAX)throw new Error('Payload exceeds 8 MiB');hashes.push(hash(b));
    }
    return hash(JSON.stringify([hash(raw),hashes]));
}
export async function planPatch(ws: Workspace, store: BlobStore, base: Snapshot, raw: string, payload?: PayloadSource): Promise<Plan> {
    const patch = parsePatch(raw);
    if (patch.baseProjectSha256 && patch.baseProjectSha256 !== base.id)
        throw new Error('STALE_PROJECT: collect again');
    const state = new Map(base.entries.map(e => [e.path, e]));
    const origins = new Map(base.entries.filter(e => e.kind === 'file').map(e => [e.path, e.sha256]));
    const payloadHashes: string[] = [];
    let budget = 0;
    const checked = async (p: string): Promise<void> => {
        await ws.resolve(p);
        if (process.platform === 'win32' && [...state.keys()].some(k => k !== p && k.toLowerCase() === p.toLowerCase()))
            throw new Error(`Case collision: ${p}`);
    };
    const parents = async (p: string): Promise<void> => {
        const i = p.lastIndexOf('/');
        if (i < 0)
            return;
        const parent = p.slice(0, i);
        await checked(parent);
        await parents(parent);
        const e = state.get(parent);
        if (e?.kind === 'file')
            throw new Error(`Parent is a file: ${parent}`);
        if (!e)
            state.set(parent, { path: parent, kind: 'directory' });
    };
    const absent = async (p: string): Promise<void> => {
        await checked(p);
        if (state.has(p))
            throw new Error(`Destination exists: ${p}`);
        await parents(p);
    };
    const file = async (p: string, h: string | undefined, required: boolean): Promise<Extract<Entry, {
        kind: 'file';
    }>> => {
        await checked(p);
        const e = state.get(p);
        if (e?.kind !== 'file')
            throw new Error(`File does not exist: ${p}`);
        const orig = origins.get(p);
        if (required && orig && !h)
            throw new Error(`expectedSha256 required: ${p}`);
        if (h && h !== (orig ?? e.sha256))
            throw new Error(`Stale file hash: ${p}`);
        return e;
    };
    const text = async (e: Extract<Entry, {
        kind: 'file';
    }>) => {
        if (e.size > MAX)
            throw new Error('File exceeds 8 MiB');
        budget += e.size;
        if (budget > 64 * 1024 * 1024)
            throw new Error('Patch text budget exceeded');
        return decode(await store.read(e.sha256));
    };
    const content = async (s: Content): Promise<string> => {
        if ('content' in s)
            return s.content;
        if ('lines' in s)
            return s.lines.join('\n') + (s.finalNewline ? '\n' : '');
        const fs = await import('node:fs/promises');
        const b = payload ? await payload(s.contentFile) : await (async () => {
            const p = await ws.internal(s.contentFile);
            if ((await fs.stat(p)).size > MAX) throw new Error('Payload exceeds 8 MiB');
            return fs.readFile(p);
        })();
        if (b.length > MAX) throw new Error('Payload exceeds 8 MiB');
        payloadHashes.push(hash(b));
        return decode(b).text;
    };
    const put = async (p: string, b: Buffer): Promise<void> => {
        if (b.length > MAX)
            throw new Error('Output exceeds 8 MiB');
        budget += b.length;
        if (budget > 64 * 1024 * 1024)
            throw new Error('Patch text budget exceeded');
        state.set(p, { path: p, kind: 'file', sha256: await store.put(b), size: b.length });
    };
    for (const [i, o] of patch.ops.entries()) {
        try {
            switch (o.op) {
                case 'create':
                    await absent(o.path);
                    origins.delete(o.path);
                    await put(o.path, encode(await content(o.source)));
                    break;
                case 'createDirectory':
                    await absent(o.path);
                    state.set(o.path, { path: o.path, kind: 'directory' });
                    break;
                case 'copy':
                case 'rename': {
                    const e = await file(o.from, o.expectedSha256, true);
                    await absent(o.to);
                    state.set(o.to, { ...e, path: o.to });
                    const orig = origins.get(o.from);
                    if (orig)
                        origins.set(o.to, orig);
                    else
                        origins.delete(o.to);
                    if (o.op === 'rename') {
                        state.delete(o.from);
                        origins.delete(o.from);
                    }
                    break;
                }
                case 'delete':
                    await file(o.path, o.expectedSha256, true);
                    state.delete(o.path);
                    origins.delete(o.path);
                    break;
                case 'write': {
                    const e = await file(o.path, o.expectedSha256, true);
                    await put(o.path, encode(await content(o.source), await text(e)));
                    break;
                }
                case 'replace':
                case 'insertBefore':
                case 'insertAfter': {
                    const e = await file(o.path, o.expectedSha256, false), old = await text(e), input = normalize(old.text);
                    const anchor = normalize(o.op === 'replace' ? o.find : o.anchor ?? '');
                    if (!anchor)
                        throw new Error('Empty anchor');
                    const segments = input.split(anchor);
                    const count = segments.length - 1, expected = o.op === 'replace' ? o.expectedCount : 1;
                    if (count !== expected)
                        throw new Error(`Anchor matches ${count}; expected ${expected}`);
                    const replacement = o.op === 'replace' ? o.replace : o.op === 'insertBefore' ? await content(o.source) + anchor : anchor + await content(o.source);
                    await put(o.path, encode(segments.join(normalize(replacement)), old));
                    break;
                }
            }
        }
        catch (e) {
            throw new Error(`Operation ${i + 1}: ${String(e)}`);
        }
    }
    const after = snapshot(state.values()), changes = compare(base, after), patchSha256 = hash(JSON.stringify([hash(raw), payloadHashes])), planSha256 = hash(JSON.stringify([base.id, patchSha256, after.id]));
    return { patch, patchSha256, planSha256, before: base, after, changes };
}
