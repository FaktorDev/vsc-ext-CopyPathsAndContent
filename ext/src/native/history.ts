import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Workspace, WorkspaceLock, BlobStore, missing, excluded, validPath, hashFile } from './filesystem';
import { Snapshot, Entry, Checkpoint, HistoryState, Change, EditSession, snapshot, compare, same, obj, str, array, isHash } from './model';
import { Plan, planPatch, PayloadSource } from './patch';
const EMPTY: HistoryState = { version: 1, revision: 0, current: null, ids: [] };
const uuid = (v: unknown): string => {
    const s = str(v);
    if (!/^[a-f0-9-]{36}$/.test(s))
        throw new Error('Invalid checkpoint ID');
    return s;
};
const hsh = (v: unknown): string => {
    if (!isHash(v))
        throw new Error('Invalid hash');
    return v;
};
function stateValue(v: unknown): HistoryState {
    const o = obj(v), ids = array(o.ids).map(uuid), current = o.current === null ? null : uuid(o.current);
    if (o.version !== 1 || typeof o.revision !== 'number' || !Number.isSafeInteger(o.revision) || o.revision < 0 || new Set(ids).size !== ids.length || (current !== null && !ids.includes(current)))
        throw new Error('Invalid history state');
    let editSession: EditSession | undefined;
    if (o.editSession !== undefined) {
        const e = obj(o.editSession);
        editSession = { id: uuid(e.id), baseCheckpointId: uuid(e.baseCheckpointId), baseSnapshotId: hsh(e.baseSnapshotId), startedAt: str(e.startedAt) };
        if (editSession.baseCheckpointId !== current || !ids.includes(editSession.baseCheckpointId)) throw new Error('Invalid edit session base');
    }
    return { version: 1, revision: o.revision, current, ids, ...(editSession ? { editSession } : {}) };
}
function entryValue(v: unknown): Entry {
    const o = obj(v), p = str(o.path);
    validPath(p);
    if (excluded(p))
        throw new Error('Excluded snapshot entry');
    if (o.kind === 'directory')
        return { path: p, kind: 'directory' };
    if (o.kind !== 'file' || typeof o.size !== 'number' || !Number.isSafeInteger(o.size) || o.size < 0)
        throw new Error('Invalid snapshot entry');
    return { path: p, kind: 'file', sha256: hsh(o.sha256), size: o.size };
}
function checkpointValue(v: unknown): Checkpoint {
    const o = obj(v), kind = o.kind;
    if (kind !== 'initial' && kind !== 'manual' && kind !== 'patch')
        throw new Error('Invalid checkpoint kind');
    return { id: uuid(o.id), parentIds: array(o.parentIds).map(uuid), snapshotId: hsh(o.snapshotId), kind, title: str(o.title), createdAt: str(o.createdAt), ...(o.patchId === undefined ? {} : { patchId: str(o.patchId) }), ...(o.patchSha256 === undefined ? {} : { patchSha256: hsh(o.patchSha256) }) };
}
interface Journal {
    version: 1;
    id: string;
    before: string;
    after: string;
    oldState: HistoryState;
    newState: HistoryState;
}
function journalValue(v: unknown): Journal {
    const o = obj(v);
    if (o.version !== 1)
        throw new Error('Unknown journal version');
    return { version: 1, id: uuid(o.id), before: hsh(o.before), after: hsh(o.after), oldState: stateValue(o.oldState), newState: stateValue(o.newState) };
}
export type FaultHook = (phase: string) => void | Promise<void>;
export class History {
    readonly blobs: BlobStore;
    readonly lock: WorkspaceLock;
    constructor(readonly ws: Workspace, private readonly fault: FaultHook = () => {
    }) {
        this.blobs = new BlobStore(ws);
        this.lock = new WorkspaceLock(ws);
    }
    async state(): Promise<HistoryState> {
        try {
            return stateValue(await this.ws.readJson('history/state.json'));
        }
        catch (e) {
            if (missing(e))
                return EMPTY;
            throw e;
        }
    }
    async getSnapshot(id: string): Promise<Snapshot> {
        const v = obj(await this.ws.readJson(`history/snapshots/${hsh(id)}.json`));
        const s = snapshot(array(v.entries).map(entryValue));
        if (v.id !== id || v.policy !== s.policy || s.id !== id)
            throw new Error('Corrupt snapshot');
        return s;
    }
    async saveSnapshot(s: Snapshot): Promise<void> {
        if (snapshot(s.entries).id !== s.id)
            throw new Error('Snapshot hash mismatch');
        for (const e of s.entries)
            if (e.kind === 'file')
                await this.blobs.verify(e.sha256);
        try {
            await this.getSnapshot(s.id);
            return;
        }
        catch (e) {
            if (!missing(e))
                throw e;
        }
        await this.ws.writeJson(`history/snapshots/${s.id}.json`, s);
    }
    async capture(signal?: AbortSignal): Promise<Snapshot> {
        const s = await this.ws.scan(signal);
        await this.blobs.capture(s, signal);
        if ((await this.ws.scan(signal)).id !== s.id)
            throw new Error('Project changed during capture');
        await this.saveSnapshot(s);
        return s;
    }
    async checkpoint(id: string): Promise<Checkpoint> {
        const c = checkpointValue(await this.ws.readJson(`history/checkpoints/${uuid(id)}.json`));
        if (c.id !== id)
            throw new Error('Checkpoint ID mismatch');
        return c;
    }
    async list(): Promise<Checkpoint[]> {
        const state = await this.state();
        return Promise.all(state.ids.map(id => this.checkpoint(id)));
    }
    async currentSnapshot(state?: HistoryState): Promise<Snapshot | null> {
        const s = state ?? await this.state();
        return s.current ? this.getSnapshot((await this.checkpoint(s.current)).snapshotId) : null;
    }
    async journal(): Promise<Journal | null> {
        try {
            return journalValue(await this.ws.readJson('transactions/active.json'));
        }
        catch (e) {
            if (missing(e))
                return null;
            throw e;
        }
    }
    async ensureClear(): Promise<void> {
        if (await this.journal())
            throw new Error('RECOVERY_REQUIRED: recover interrupted transaction first');
    }
    private async makeCheckpoint(s: Snapshot, old: HistoryState, kind: Checkpoint['kind'], title: string, plan?: Plan): Promise<{
        checkpoint: Checkpoint;
        state: HistoryState;
    }> {
        const c: Checkpoint = { id: randomUUID(), parentIds: old.current ? [old.current] : [], snapshotId: s.id, kind, title, createdAt: new Date().toISOString(), ...(plan ? { patchId: plan.patch.id, patchSha256: plan.patchSha256 } : {}) };
        await this.ws.writeJson(`history/checkpoints/${c.id}.json`, c);
        return { checkpoint: c, state: { version: 1, revision: old.revision + 1, current: c.id, ids: [...old.ids, c.id] } };
    }
    private async commitSnapshot(s: Snapshot, old: HistoryState, kind: 'initial' | 'manual', title: string): Promise<HistoryState> {
        const result = await this.makeCheckpoint(s, old, kind, title);
        if ((await this.ws.scan()).id !== s.id)
            throw new Error('Project changed before commit');
        await this.ws.writeJson('history/state.json', result.state);
        return result.state;
    }
    async initialize(s: Snapshot): Promise<HistoryState> {
        const old = await this.state();
        return old.current ? old : this.commitSnapshot(s, old, 'initial', 'Initial state');
    }
    async collectSnapshot(signal?: AbortSignal): Promise<Snapshot> {
        return this.lock.run(async () => {
            await this.ensureClear();
            this.requirePatchMode(await this.state());
            const s = await this.capture(signal);
            await this.initialize(s);
            return s;
        });
    }
    private requirePatchMode(state: HistoryState): void {
        if (state.editSession) throw new Error('EDIT_SESSION_ACTIVE: finish or discard editing first');
    }
    private session(state: HistoryState, id: string): EditSession {
        if (!state.editSession || state.editSession.id !== id) throw new Error('STALE_EDIT_SESSION');
        return state.editSession;
    }
    private endSession(state: HistoryState): HistoryState {
        const { editSession: _session, ...rest } = state;
        return { ...rest, revision: state.revision + 1 };
    }
    async startEdit(expected: string, captureManual: boolean, guard: () => void = () => {}): Promise<EditSession> {
        return this.lock.run(async () => {
            await this.ensureClear();
            let state = await this.state();
            this.requirePatchMode(state);
            const live = await this.capture();
            if (live.id !== expected) throw new Error('STALE_PROJECT');
            guard();
            state = await this.initialize(live);
            if ((await this.currentSnapshot(state))?.id !== live.id) {
                if (!captureManual) throw new Error('MANUAL_CHANGES');
                state = await this.commitSnapshot(live, state, 'manual', 'Manual changes before editing');
            }
            if (!state.current) throw new Error('Missing initial checkpoint');
            const editSession: EditSession = { id: randomUUID(), baseCheckpointId: state.current, baseSnapshotId: live.id, startedAt: new Date().toISOString() };
            if ((await this.ws.scan()).id !== live.id) throw new Error('STALE_PROJECT');
            guard();
            await this.ws.writeJson('history/state.json', { ...state, revision: state.revision + 1, editSession });
            return editSession;
        });
    }
    async finishEdit(id: string, title: string, expected: string, guard: () => void = () => {}): Promise<HistoryState> {
        return this.lock.run(async () => {
            await this.ensureClear();
            const old = await this.state(), session = this.session(old, id), live = await this.capture();
            if ((await this.checkpoint(session.baseCheckpointId)).snapshotId !== session.baseSnapshotId) throw new Error('Session base mismatch');
            if (live.id !== expected) throw new Error('STALE_PROJECT');
            const next = live.id === session.baseSnapshotId ? this.endSession(old) : (await this.makeCheckpoint(live, old, 'manual', title.trim() || 'Manual edit')).state;
            await this.fault('editBeforePublish');
            if ((await this.ws.scan()).id !== live.id) throw new Error('STALE_PROJECT');
            guard();
            await this.ws.writeJson('history/state.json', next);
            await this.fault('editPublished');
            return next;
        });
    }
    async discardEdit(id: string, expected: string, guard: () => void = () => {}): Promise<HistoryState> {
        return this.lock.run(async () => {
            await this.ensureClear();
            const old = await this.state(), session = this.session(old, id), before = await this.capture();
            if (before.id !== expected) throw new Error('STALE_PROJECT');
            const target = await this.getSnapshot(session.baseSnapshotId);
            if ((await this.checkpoint(session.baseCheckpointId)).snapshotId !== target.id) throw new Error('Session base mismatch');
            const next = this.endSession(old);
            await this.transact(before, target, old, next, guard);
            return next;
        });
    }
    async commit(title: string, expected: string): Promise<HistoryState> {
        return this.lock.run(async () => {
            await this.ensureClear();
            const s = await this.capture();
            if (s.id !== expected)
                throw new Error('STALE_PROJECT');
            const old = await this.state(), current = await this.currentSnapshot(old);
            this.requirePatchMode(old);
            if (current?.id === s.id)
                return old;
            return this.commitSnapshot(s, old, old.current ? 'manual' : 'initial', title.trim() || 'Manual changes');
        });
    }
    async preview(raw: string, payload?: PayloadSource): Promise<Plan> {
        return this.lock.run(async () => {
            await this.ensureClear();
            const base = await this.capture();
            return planPatch(this.ws, this.blobs, base, raw, payload);
        });
    }
    async apply(raw: string, expectedPlan: string, captureManual: boolean, guard: () => void = () => {
    }, payload?: PayloadSource): Promise<HistoryState> {
        return this.lock.run(async () => {
            await this.ensureClear();
            this.requirePatchMode(await this.state());
            const base = await this.capture();
            const plan = await planPatch(this.ws, this.blobs, base, raw, payload);
            if (!plan.patch.baseProjectSha256)
                throw new Error('Collect again: baseProjectSha256 is required');
            if (plan.planSha256 !== expectedPlan)
                throw new Error('STALE_PLAN');
            if (!plan.changes.length)
                throw new Error('Patch has no changes');
            let old = await this.initialize(base);
            if ((await this.currentSnapshot(old))?.id !== base.id) {
                if (!captureManual)
                    throw new Error('MANUAL_CHANGES');
                old = await this.commitSnapshot(base, old, 'manual', 'Manual changes before patch');
            }
            await this.saveSnapshot(plan.after);
            const next = await this.makeCheckpoint(plan.after, old, 'patch', plan.patch.title, plan);
            await this.transact(base, plan.after, old, next.state, guard);
            return next.state;
        });
    }
    async restore(id: string, expected: string, captureManual: boolean, guard: () => void = () => {
    }): Promise<HistoryState> {
        return this.lock.run(async () => {
            await this.ensureClear();
            let old = await this.state();
            this.requirePatchMode(old);
            if (!old.ids.includes(id))
                throw new Error('Checkpoint not found');
            const base = await this.capture();
            if (base.id !== expected)
                throw new Error('STALE_PROJECT');
            if ((await this.currentSnapshot(old))?.id !== base.id) {
                if (!captureManual)
                    throw new Error('MANUAL_CHANGES');
                old = await this.commitSnapshot(base, old, 'manual', 'Manual changes before restore');
            }
            const target = await this.getSnapshot((await this.checkpoint(id)).snapshotId);
            await this.transact(base, target, old, { ...old, current: id, revision: old.revision + 1 }, guard);
            return this.state();
        });
    }
    private async preflight(changes: readonly Change[]): Promise<void> {
        if (process.platform === 'win32') {
            const keys = changes.map(c => c.path.toLowerCase());
            if (new Set(keys).size !== keys.length)
                throw new Error('Case-only path replacement unsupported');
        }
        for (const c of changes) {
            await this.ws.resolve(c.path);
            if (c.before && c.after && c.before.kind !== c.after.kind)
                throw new Error(`File/directory type replacement unsupported: ${c.path}`);
            if (c.before?.kind === 'directory' && !c.after) {
                const dir = await this.ws.resolve(c.path);
                for (const name of await fs.readdir(dir)) {
                    const child = c.path + '/' + name;
                    if (!changes.some(x => x.path === child && x.after === null))
                        throw new Error(`Directory contains untracked data: ${child}`);
                }
            }
            if (c.after?.kind === 'file')
                await this.blobs.verify(c.after.sha256);
            if (c.before?.kind === 'file')
                await this.blobs.verify(c.before.sha256);
        }
    }
    private async mutate(changes: readonly Change[], guard: () => void, withFault = true): Promise<void> {
        const order = (c: Change): number => c.after?.kind === 'directory' ? 0 : c.after?.kind === 'file' ? 1 : c.before?.kind === 'file' ? 2 : 3;
        const sorted = [...changes].sort((a, b) => order(a) - order(b) || (order(a) === 3 ? b.path.split('/').length - a.path.split('/').length : a.path.split('/').length - b.path.split('/').length));
        for (const c of sorted) {
            guard();
            const actual = await this.ws.entry(c.path);
            if (same(actual, c.after))
                continue;
            if (!same(actual, c.before))
                throw new Error(`External change: ${c.path}`);
            const full = await this.ws.resolve(c.path);
            if (c.after?.kind === 'directory')
                await fs.mkdir(full);
            else if (c.after?.kind === 'file') {
                const source = await this.blobs.verify(c.after.sha256), dir = await this.ws.mkdirInternal('staging'), tmp = path.join(dir, randomUUID());
                try {
                    await fs.copyFile(source, tmp);
                    const h = await fs.open(tmp, 'r+');
                    try {
                        await h.sync();
                    }
                    finally {
                        await h.close();
                    }
                    if (await hashFile(tmp) !== c.after.sha256)
                        throw new Error('Staging corruption');
                    guard();
                    if (!same(await this.ws.entry(c.path), c.before))
                        throw new Error(`External change: ${c.path}`);
                    await this.ws.resolve(c.path);
                    if (c.before === null) {
                        await fs.link(tmp, full);
                        await fs.unlink(tmp);
                    }
                    else
                        await fs.rename(tmp, full);
                }
                finally {
                    await fs.unlink(tmp).catch(() => undefined);
                }
            }
            else if (c.before?.kind === 'directory')
                await fs.rmdir(full);
            else
                await fs.unlink(full);
            if (withFault)
                await this.fault('file:' + c.path);
        }
    }
    private async transact(before: Snapshot, after: Snapshot, oldState: HistoryState, newState: HistoryState, guard: () => void): Promise<void> {
        const changes = compare(before, after);
        await this.preflight(changes);
        if ((await this.ws.scan()).id !== before.id)
            throw new Error('STALE_PROJECT');
        guard();
        const j: Journal = { version: 1, id: randomUUID(), before: before.id, after: after.id, oldState, newState };
        await this.ws.writeJson('transactions/active.json', j);
        try {
            await this.fault('prepared');
            await this.mutate(changes, guard);
            if ((await this.ws.scan()).id !== after.id)
                throw new Error('Final state mismatch');
            guard();
            await this.fault('filesVerified');
            await this.ws.writeJson('history/state.json', newState);
            await this.fault('published');
            await fs.unlink(await this.ws.internal('transactions/active.json'));
        }
        catch (e) {
            try {
                await this.recoverLocked(guard);
            }
            catch (recovery) {
                throw new Error(`RECOVERY_REQUIRED: ${String(e)}; ${String(recovery)}`);
            }
            if (JSON.stringify(await this.state()) === JSON.stringify(newState))
                return;
            throw new Error(`Transaction interrupted: ${String(e)}; history reconciled`);
        }
    }
    private async recoverLocked(guard: () => void): Promise<void> {
        const j = await this.journal();
        if (!j)
            return;
        const before = await this.getSnapshot(j.before), after = await this.getSnapshot(j.after), state = await this.state();
        const eq = (x: HistoryState, y: HistoryState) => JSON.stringify(x) === JSON.stringify(y);
        if (eq(state, j.newState)) {
            if ((await this.ws.scan()).id !== after.id)
                throw new Error('Published state changed; preserve files');
            await fs.unlink(await this.ws.internal('transactions/active.json'));
            return;
        }
        if (!eq(state, j.oldState))
            throw new Error('History pointer changed');
        const reverse: Change[] = [];
        for (const c of compare(before, after)) {
            const actual = await this.ws.entry(c.path);
            if (same(actual, c.before))
                continue;
            if (!same(actual, c.after))
                throw new Error(`Recovery conflict: ${c.path}`);
            reverse.push({ path: c.path, before: c.after, after: c.before });
        }
        await this.preflight(reverse);
        await this.mutate(reverse, guard, false);
        if ((await this.ws.scan()).id !== before.id)
            throw new Error('Recovery preserved unrelated external changes; inspect workspace');
        await fs.unlink(await this.ws.internal('transactions/active.json'));
    }
    async recover(guard: () => void = () => {
    }): Promise<void> {
        guard();
        await this.ws.mkdirInternal('transactions');
        const gate = await this.ws.internal('transactions/recovery.lock');
        await fs.mkdir(gate);
        try {
            await this.lock.clearDeadOwner();
            await this.lock.run(async () => {
                guard();
                await this.recoverLocked(guard);
            });
        }
        finally {
            await fs.rmdir(gate);
        }
    }
}
