import * as vscode from 'vscode';
export type IconId = 'collect'|'import'|'patch'|'preview'|'apply'|'edit'|'commit'|'discard'|'restore'|'undo'|'redo'|'added'|'modified'|'deleted'|'ready'|'pending'|'stale'|'conflict'|'failed'|'recovery'|'verification'|'initial'|'current'|'copy'|'refresh';
export class IconRegistry {
    constructor(private readonly root: vscode.Uri) {}
    resolve(id: IconId): { light: vscode.Uri; dark: vscode.Uri } {
        return {light:vscode.Uri.joinPath(this.root,'media','icons','light',id+'.svg'),dark:vscode.Uri.joinPath(this.root,'media','icons','dark',id+'.svg')};
    }
}
