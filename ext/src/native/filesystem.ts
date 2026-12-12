import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { Entry, hash, isHash, obj, ordinal, snapshot, Snapshot, strictJson } from './model';
export function missing(e: unknown): boolean {
    return typeof e === 'object' && e !== null && 'code' in e && e.code === 'ENOENT';
}
export function excluded(p: string): boolean {
    return p.split('/').some(s => ['.git', '.patch', 'node_modules', 'bin', 'obj', '.vs', 'out', 'dist', 'artifacts', '.vscode-test', 'coverage'].includes(s.toLowerCase()) || /^\.env/i.test(s) || /\.(pem|key|pfx|p12)$/i.test(s));
}
export function validPath(p: string): void {
    if (!p || p.split('/').some(s => !s || s === '.' || s === '..' || /[\\:\x00-\x1f<>"|?*]/.test(s) || /[. ]$/.test(s) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(s)))
        throw new Error(`Invalid relative path: ${p}`);
}
export class Workspace {
    constructor(readonly root: string) {
        if (!path.isAbsolute(root))
            throw new Error('Absolute workspace required');
    }
    async resolve(p: string, internal = false): Promise<string> {
        validPath(p);
        if (internal ? !p.startsWith('.patch/') : excluded(p))
            throw new Error(`Excluded path: ${p}`);
        const real = await fs.realpath(this.root);
        if (path.relative(real, this.root) !== '')
            throw new Error('Workspace root contains a link');
        let current = this.root;
        for (const part of p.split('/')) {
            current = path.join(current, part);
            try {
                const s = await fs.lstat(current);
                if (s.isSymbolicLink())
                    throw new Error(`Link/junction not supported: ${p}`);
            }
            catch (e) {
                if (!missing(e))
                    throw e;
            }
        }
        return current;
    }
    async internal(p: string): Promise<string> {
        return this.resolve('.patch/' + p, true);
    }
    async mkdirInternal(p: string): Promise<string> {
        const full = await this.internal(p);
        await fs.mkdir(full, { recursive: true });
        return this.internal(p);
    }
    async readInternal(p: string): Promise<Buffer> {
        const full = await this.internal(p);
        return fs.readFile(full);
    }
    async readJson(p: string): Promise<unknown> {
        return strictJson((await this.readInternal(p)).toString('utf8'));
    }
    async writeJson(p: string, value: unknown): Promise<void> {
        const full = await this.internal(p);
        await fs.mkdir(path.dirname(full), { recursive: true });
        await atomicWrite(full, Buffer.from(JSON.stringify(value, null, 2) + '\n'));
    }
    async entry(p: string): Promise<Entry | null> {
        const full = await this.resolve(p);
        try {
            const s = await fs.lstat(full);
            if (s.isDirectory())
                return { path: p, kind: 'directory' };
            if (!s.isFile())
                throw new Error(`Unsupported file: ${p}`);
            return { path: p, kind: 'file', sha256: await hashFile(full), size: s.size };
        }
        catch (e) {
            if (missing(e))
                return null;
            throw e;
        }
    }
    async enumerate(): Promise<string[]> {
        const result: string[] = [];
        const walk = async (dir: string, prefix: string): Promise<void> => {
            for (const item of await fs.readdir(dir, { withFileTypes: true })) {
                const rel = prefix + item.name;
                if (excluded(rel) || item.isSymbolicLink())
                    continue;
                validPath(rel);
                if (!item.isDirectory() && !item.isFile())
                    throw new Error(`Unsupported entry: ${rel}`);
                result.push(rel);
                if (result.length > 100000)
                    throw new Error('Tracking entry limit exceeded');
                if (item.isDirectory())
                    await walk(await this.resolve(rel), rel + '/');
            }
        };
        await walk(this.root, '');
        return result.sort(ordinal);
    }
    async scan(signal?: AbortSignal): Promise<Snapshot> {
        const entries: Entry[] = [];
        for (const p of await this.enumerate()) {
            signal?.throwIfAborted();
            const e = await this.entry(p);
            if (!e)
                throw new Error('Project changed during scan');
            entries.push(e);
        }
        return snapshot(entries);
    }
}
export async function hashFile(file: string): Promise<string> {
    const h = createHash('sha256');
    for await (const chunk of createReadStream(file))
        h.update(chunk);
    return h.digest('hex');
}
export async function atomicWrite(file: string, bytes: Uint8Array, temp?: string): Promise<void> {
    const tmp = temp ?? path.join(path.dirname(file), `.faktor-${randomUUID()}.tmp`);
    const handle = await fs.open(tmp, 'wx');
    try {
        try {
            await handle.writeFile(bytes);
            await handle.sync();
        }
        finally {
            await handle.close();
        }
        await fs.rename(tmp, file);
    }
    catch (e) {
        await fs.unlink(tmp).catch(() => undefined);
        throw e;
    }
}
export class BlobStore {
    constructor(readonly ws: Workspace) {
    }
    async location(h: string): Promise<string> {
        if (!isHash(h))
            throw new Error('Invalid blob hash');
        return this.ws.internal(`blobs/${h.slice(0, 2)}/${h}`);
    }
    async verify(h: string): Promise<string> {
        const p = await this.location(h);
        if (await hashFile(p) !== h)
            throw new Error(`Corrupt blob ${h}`);
        return p;
    }
    async put(bytes: Uint8Array): Promise<string> {
        const h = hash(bytes), p = await this.location(h);
        await this.ws.mkdirInternal(`blobs/${h.slice(0, 2)}`);
        try {
            await this.verify(h);
        }
        catch (e) {
            if (!missing(e))
                throw e;
            await atomicWrite(p, bytes);
        }
        return h;
    }
    async capture(s: Snapshot, signal?: AbortSignal): Promise<void> {
        for (const e of s.entries) {
            signal?.throwIfAborted();
            if (e.kind === 'directory')
                continue;
            try {
                await this.verify(e.sha256);
                continue;
            }
            catch (err) {
                if (!missing(err))
                    throw err;
            }
            const src = await this.ws.resolve(e.path);
            const dir = await this.ws.mkdirInternal('staging');
            const tmp = path.join(dir, randomUUID());
            try {
                await fs.copyFile(src, tmp);
                if (await hashFile(tmp) !== e.sha256)
                    throw new Error(`Project changed: ${e.path}`);
                const handle = await fs.open(tmp, 'r+');
                try {
                    await handle.sync();
                }
                finally {
                    await handle.close();
                }
                await this.ws.mkdirInternal(`blobs/${e.sha256.slice(0, 2)}`);
                await fs.rename(tmp, await this.location(e.sha256));
            }
            finally {
                await fs.unlink(tmp).catch(() => undefined);
            }
        }
    }
    async read(h: string): Promise<Buffer> {
        const p = await this.verify(h);
        const b = await fs.readFile(p);
        if (hash(b) !== h)
            throw new Error('Blob changed');
        return b;
    }
}
export class WorkspaceLock {
    constructor(private readonly ws: Workspace) {
    }
    async run<T>(fn: () => Promise<T>): Promise<T> {
        const p = await this.ws.internal('transactions/workspace.lock');
        await this.ws.mkdirInternal('transactions');
        try {
            await fs.mkdir(p);
        }
        catch (e) {
            throw new Error(`Workspace busy or interrupted; use Recover: ${String(e)}`);
        }
        try {
            await this.ws.writeJson('transactions/workspace.lock/owner.json', { pid: process.pid, host: hostname() });
            return await fn();
        }
        finally {
            await fs.unlink(path.join(p, 'owner.json')).catch(() => undefined);
            await fs.rmdir(p);
        }
    }
    async clearDeadOwner(): Promise<void> {
        const p = await this.ws.internal('transactions/workspace.lock');
        let owner: Record<string, unknown>;
        try {
            owner = obj(await this.ws.readJson('transactions/workspace.lock/owner.json'));
        }
        catch (e) {
            if (missing(e)) {
                try {
                    await fs.lstat(p);
                }
                catch (err) {
                    if (missing(err))
                        return;
                    throw err;
                }
                throw new Error('Lock has no owner; close all VS Code windows before manually removing the empty lock directory.');
            }
            throw e;
        }
        if (owner.host !== hostname() || typeof owner.pid !== 'number' || !Number.isSafeInteger(owner.pid) || owner.pid <= 0)
            throw new Error('Cannot establish lock owner');
        try {
            process.kill(owner.pid, 0);
        }
        catch (e) {
            if (typeof e === 'object' && e !== null && 'code' in e && e.code === 'ESRCH') {
                await fs.unlink(path.join(p, 'owner.json'));
                await fs.rmdir(p);
                return;
            }
            throw e;
        }
        throw new Error('Lock owner is still alive.');
    }
}
