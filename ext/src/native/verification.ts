import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { History } from './history';
import { obj, str, array } from './model';
export interface Profile {
    id: string;
    title: string;
    executable: string;
    args: string[];
    cwd: string;
    timeoutSeconds: number;
}
export interface VerificationResult {
    id: string;
    checkpointId: string;
    projectSha256: string;
    profileId: string;
    status: 'passed' | 'failed' | 'timedOut' | 'stateChanged';
    exitCode: number | null;
    durationMs: number;
    log: string;
    startedAt: string;
}
export function profiles(value: unknown): Profile[] {
    return array(value).map(v => {
        const o = obj(v), timeout = o.timeoutSeconds ?? 300;
        if (typeof timeout !== 'number' || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 3600)
            throw new Error('Invalid timeout');
        return { id: str(o.id), title: str(o.title), executable: str(o.executable), args: array(o.args ?? []).map(str), cwd: str(o.cwd ?? '.'), timeoutSeconds: timeout };
    });
}
export async function verify(history: History, profile: Profile): Promise<VerificationResult> {
    return history.lock.run(async () => {
        await history.ensureClear();
        const state = await history.state(), base = await history.currentSnapshot(state);
        if (!base || !state.current || (await history.ws.scan()).id !== base.id)
            throw new Error('Commit local changes before verification');
        const cwd = profile.cwd === '.' ? history.ws.root : await history.ws.resolve(profile.cwd);
        const id = randomUUID(), started = Date.now();
        let log = '', timedOut = false;
        const exitCode = await new Promise<number | null>((resolve, reject) => {
            const child = spawn(profile.executable, profile.args, { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
            const append = (b: Buffer) => {
                if (log.length < 1024 * 1024)
                    log += b.toString('utf8').slice(0, 1024 * 1024 - log.length);
            };
            child.stdout.on('data', append);
            child.stderr.on('data', append);
            const timer = setTimeout(() => {
                timedOut = true;
                child.kill('SIGKILL');
            }, profile.timeoutSeconds * 1000);
            child.once('error', e => {
                clearTimeout(timer);
                reject(e);
            });
            child.once('close', code => {
                clearTimeout(timer);
                resolve(code);
            });
        });
        const changed = (await history.ws.scan()).id !== base.id;
        const result: VerificationResult = { id, checkpointId: state.current, projectSha256: base.id, profileId: profile.id, status: changed ? 'stateChanged' : timedOut ? 'timedOut' : exitCode === 0 ? 'passed' : 'failed', exitCode, durationMs: Date.now() - started, log, startedAt: new Date(started).toISOString() };
        await history.ws.writeJson(`results/${id}.json`, result);
        return result;
    });
}
export async function results(history: History): Promise<unknown[]> {
    try {
        const dir = await history.ws.internal('results');
        const names = (await fs.readdir(dir)).filter(n => /^[a-f0-9-]{36}\.json$/.test(n));
        return Promise.all(names.map(n => history.ws.readJson('results/' + n)));
    }
    catch (e) {
        if (typeof e === 'object' && e !== null && 'code' in e && e.code === 'ENOENT')
            return [];
        throw e;
    }
}
