import { crc32 } from './zipReader';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { History } from './history';
import { Entry, Snapshot } from './model';
import { missing, validPath } from './filesystem';
import { decode } from './patch';
export function patterns(s: string): string[] {
    return s.split(/[\n;]/).map(x => x.trim()).filter(Boolean);
}
const norm = (s: string) => s.replace(/\\/g, '/');
function regex(p: string): string {
    let out = '';
    for (let i = 0; i < p.length; i++) {
        const c = p[i];
        if (c === '*' && p[i + 1] === '*') {
            i++;
            if (p[i + 1] === '/') {
                i++;
                out += '(?:.*/)?';
            }
            else
                out += '.*';
        }
        else if (c === '*')
            out += '[^/]*';
        else if (c === '?')
            out += '[^/]';
        else
            out += c?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') ?? '';
    }
    return out;
}
export function glob(pattern: string, p: string): boolean {
    return new RegExp('^' + regex(norm(pattern).replace(/^\//, '')) + '$', process.platform === 'win32' ? 'i' : '').test(p);
}
export function ignored(p: string, rules: readonly string[]): boolean {
    let result = false;
    const pieces = p.split('/');
    for (let raw of rules) {
        raw = norm(raw.trim());
        if (!raw || raw.startsWith('#'))
            continue;
        const neg = raw.startsWith('!');
        if (neg)
            raw = raw.slice(1);
        const anchored = raw.startsWith('/'), dir = raw.endsWith('/');
        raw = raw.replace(/^\/+|\/+$/g, '');
        if (!raw)
            continue;
        const candidates = pieces.map((_, i) => pieces.slice(0, i + 1).join('/')).filter((_, i) => !dir || i < pieces.length - 1);
        if (candidates.some(c => anchored ? glob(raw, c) : raw.includes('/') ? glob(raw, c) || glob('**/' + raw, c) : glob(raw, c.split('/').at(-1) ?? '')))
            result = !neg;
    }
    return result;
}
export function select(entries: readonly Entry[], queries: readonly string[]): Set<string> {
    const paths = entries.filter(e => e.kind === 'file').map(e => e.path);
    const result = new Set<string>();
    for (let q of queries) {
        q = norm(q.trim()).replace(/^\.\//, '').replace(/\/$/, '');
        if (q === '.' || q === '**' || q === '**/*' || q === '') {
            paths.forEach(p => result.add(p));
            continue;
        }
        if (q.startsWith('/') || q.includes(':') || q.split('/').includes('..'))
            throw new Error(`Invalid selection: ${q}`);
        const key = (s: string) => process.platform === 'win32' ? s.toLowerCase() : s;
        let matches = paths.filter(p => key(p) === key(q) || key(p).startsWith(key(q) + '/') || glob(q, p));
        if (!matches.length && !/[*?]/.test(q)) {
            matches = paths.filter(p => key(p).endsWith('/' + key(q)) || key(p.replace(/\.[^/.]+$/, '')) === key(q) || key(p.replace(/\.[^/.]+$/, '')).endsWith('/' + key(q)));
            if (matches.length > 1)
                throw new Error(`Ambiguous selection: ${q}`);
        }
        if (!matches.length)
            throw new Error(`No files match: ${q}`);
        matches.forEach(p => result.add(p));
    }
    return result;
}
// ZIP32 store-only writer: bounded per-entry buffers; no third-party runtime packages.
export class ZipWriter {
    private offset = 0;
    private central: Buffer[] = [];
    constructor(private readonly handle: fs.FileHandle) {
    }
    private async write(b: Buffer): Promise<void> {
        let at = 0;
        while (at < b.length) {
            const n = await this.handle.write(b, at, b.length - at, this.offset);
            if (!n.bytesWritten)
                throw new Error('ZIP write failed');
            at += n.bytesWritten;
            this.offset += n.bytesWritten;
        }
    }
    async add(name: string, b: Buffer): Promise<void> {
        validPath(name);
        const n = Buffer.from(name);
        if (n.length > 65535 || this.central.length >= 65535 || this.offset + b.length > 600 * 1024 * 1024)
            throw new Error('ZIP limit');
        const checksum = crc32(b), start = this.offset;
        const l = Buffer.alloc(30);
        l.writeUInt32LE(0x04034b50);
        l.writeUInt16LE(20, 4);
        l.writeUInt16LE(0x800, 6);
        l.writeUInt16LE(33, 12);
        l.writeUInt32LE(checksum, 14);
        l.writeUInt32LE(b.length, 18);
        l.writeUInt32LE(b.length, 22);
        l.writeUInt16LE(n.length, 26);
        await this.write(l);
        await this.write(n);
        await this.write(b);
        const c = Buffer.alloc(46);
        c.writeUInt32LE(0x02014b50);
        c.writeUInt16LE(20, 4);
        c.writeUInt16LE(20, 6);
        c.writeUInt16LE(0x800, 8);
        c.writeUInt16LE(33, 14);
        c.writeUInt32LE(checksum, 16);
        c.writeUInt32LE(b.length, 20);
        c.writeUInt32LE(b.length, 24);
        c.writeUInt16LE(n.length, 28);
        c.writeUInt32LE(start, 42);
        this.central.push(Buffer.concat([c, n]));
    }
    async finish(): Promise<void> {
        const start = this.offset;
        for (const c of this.central)
            await this.write(c);
        const e = Buffer.alloc(22);
        e.writeUInt32LE(0x06054b50);
        e.writeUInt16LE(this.central.length, 8);
        e.writeUInt16LE(this.central.length, 10);
        e.writeUInt32LE(this.offset - start, 12);
        e.writeUInt32LE(start, 16);
        await this.write(e);
        await this.handle.sync();
    }
}
export interface CollectOptions {
    includeAlso: readonly string[];
    excludePatterns: readonly string[];
    selected?: readonly string[];
    format: 'zip' | 'markdown';
    signal?: AbortSignal;
}
export async function collect(history: History, options: CollectOptions, instructions: string, schema: string): Promise<{
    snapshot: Snapshot;
    fileCount: number;
    skipped: number;
    archivePath?: string;
    text?: string;
}> {
    const s = await history.collectSnapshot(options.signal);
    const files = s.entries.filter((e): e is Extract<Entry, {
        kind: 'file';
    }> => e.kind === 'file');
    let ignore: string[] = [];
    const f = files.find(e => e.path === '.fignore');
    if (f)
        ignore = patterns(decode(await history.blobs.read(f.sha256)).text);
    const also = select(s.entries, options.includeAlso), only = options.selected ? select(s.entries, options.selected) : null;
    const chosen = files.filter(e => (!only || only.has(e.path)) && (!ignored(e.path, ignore) || also.has(e.path)) && !ignored(e.path, options.excludePatterns));
    try {
        instructions += '\n\n# Project instructions\n' + decode(await history.ws.readInternal('instructions.md')).text;
    }
    catch (e) {
        if (!missing(e))
            throw e;
    }
    const metadata: object[] = [], skipped: {
        path: string;
        reason: string;
    }[] = [], chunks: string[] = [];
    let total = 0;
    const dir = await history.ws.mkdirInternal('context'), target = path.join(dir, `context-${randomUUID()}.zip`), tmp = target + '.tmp';
    const handle = options.format === 'zip' ? await fs.open(tmp, 'wx') : undefined;
    const zip = handle ? new ZipWriter(handle) : undefined;
    let closed = false;
    try {
        for (const e of chosen) {
            options.signal?.throwIfAborted();
            if (e.size > 8 * 1024 * 1024) {
                skipped.push({ path: e.path, reason: 'File exceeds 8 MiB' });
                continue;
            }
            const b = await history.blobs.read(e.sha256);
            let text: ReturnType<typeof decode>;
            try {
                text = decode(b);
            }
            catch {
                skipped.push({ path: e.path, reason: 'Binary or non-UTF-8' });
                continue;
            }
            total += b.length;
            if (total > (zip ? 512 : 8) * 1024 * 1024)
                throw new Error('Collector size limit exceeded');
            metadata.push({ path: e.path, sha256: e.sha256, size: e.size, encoding: text.bom ? 'utf8-bom' : 'utf8', eol: text.eol });
            if (zip)
                await zip.add('files/' + e.path, b);
            else {
                const fences = [...text.text.matchAll(/`+/g)].reduce((max, m) => Math.max(max, m[0].length + 1), 3);
                const fence = '`'.repeat(fences);
                chunks.push(`${e.path}\n${fence}\n${text.text}\n${fence}`);
            }
        }
        const manifest = JSON.stringify({ version: 1, projectName: path.basename(history.ws.root), projectSha256: s.id, snapshotId: s.id, trackingPolicyVersion: 1, files: metadata, skipped }, null, 2);
        const tree = files.map(e => e.path).join('\n');
        if (zip && handle) {
            for (const [name, value] of Object.entries({ 'CONTEXT.json': manifest, 'PROJECT_TREE.txt': tree, 'GPT_INSTRUCTIONS.md': instructions, 'patch.v1.schema.json': schema }))
                await zip.add(name, Buffer.from(value));
            await zip.finish();
            await handle.close();
            closed = true;
            await fs.rename(tmp, target);
            return { snapshot: s, fileCount: metadata.length, skipped: skipped.length, archivePath: target };
        }
        return { snapshot: s, fileCount: metadata.length, skipped: skipped.length, text: [instructions, schema, manifest, tree, ...chunks].join('\n\n') };
    }
    finally {
        if (handle && !closed)
            await handle.close();
        await fs.unlink(tmp).catch(() => undefined);
    }
}
