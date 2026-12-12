import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Change, hash } from '../native/model';
import { decode } from '../native/patch';
import { Root, history } from './WorkspaceUi';
export class DiffDocuments implements vscode.TextDocumentContentProvider, vscode.Disposable {
    private texts = new Map<string, string>();
    provideTextDocumentContent(uri: vscode.Uri): string {
        return this.texts.get(uri.toString()) ?? 'Preview expired; reopen from Faktor AI.';
    }
    async open(root: Root, change: Change, label: string): Promise<void> {
        const h = history(root);
        const get = async (e: Change['before']): Promise<string> => {
            if (!e)
                return '';
            if (e.kind === 'directory')
                return '[directory]';
            if (e.size > 8 * 1024 * 1024)
                return `[large file: ${e.size} bytes, SHA-256 ${e.sha256}]`;
            let bytes: Buffer;
            if (label === 'Local changes' && e === change.after) {
                bytes = await fs.readFile(await h.ws.resolve(e.path));
                if (hash(bytes) !== e.sha256) throw new Error('Local file changed; refresh the diff');
            } else bytes = await h.blobs.read(e.sha256);
            try {
                return decode(bytes).text;
            }
            catch {
                return `[binary file: ${e.size} bytes, SHA-256 ${e.sha256}]`;
            }
        };
        const id = randomUUID(), before = vscode.Uri.from({ scheme: 'faktor-preview', path: `/${id}/before/${change.path}` }), after = vscode.Uri.from({ scheme: 'faktor-preview', path: `/${id}/after/${change.path}` });
        this.texts.set(before.toString(), await get(change.before));
        this.texts.set(after.toString(), await get(change.after));
        await vscode.commands.executeCommand('vscode.diff', before, after, `${change.path} — ${label}`);
    }
    forget(uri: vscode.Uri): void {
        this.texts.delete(uri.toString());
    }
    dispose(): void {
        this.texts.clear();
    }
}
