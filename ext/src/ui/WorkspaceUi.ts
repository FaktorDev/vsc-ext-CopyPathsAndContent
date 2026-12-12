import * as vscode from 'vscode';
import { Workspace } from '../native/filesystem';
import { History } from '../native/history';
import { Change, Checkpoint } from '../native/model';
export type Root = vscode.WorkspaceFolder;
export type Node = {
    type: 'root';
    root: Root;
} | {
    type: 'patch';
    root: Root;
    name: string;
} | {
    type: 'change';
    root: Root;
    change: Change;
    label: string;
} | {
    type: 'checkpoint';
    root: Root;
    checkpoint: Checkpoint;
    current: boolean;
} | {
    type: 'message';
    text: string;
} | {
    type: 'import';
    root: Root;
} | {
    type: 'result';
    root: Root;
    value: Record<string, unknown>;
};
export type Mode = 'patches' | 'history' | 'changes' | 'results';
export interface Settings {
    includeAlso: string;
    excludePattern: string;
}
export const message = (e: unknown): string => e instanceof Error ? e.message : String(e);
export const roots = (): Root[] => (vscode.workspace.workspaceFolders ?? []).filter(r => r.uri.scheme === 'file');
export const history = (r: Root): History => new History(new Workspace(r.uri.fsPath));
export function dirty(root: Root): boolean {
    return vscode.workspace.textDocuments.some(d => d.isDirty && vscode.workspace.getWorkspaceFolder(d.uri)?.uri.toString() === root.uri.toString());
}
export function guard(root: Root): void {
    if (!vscode.workspace.isTrusted)
        throw new Error('Trust workspace first');
    if (dirty(root))
        throw new Error('Unsaved project documents; save and retry');
}
