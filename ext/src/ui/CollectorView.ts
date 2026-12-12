import * as vscode from 'vscode';
import { obj, str } from '../native/model';
import { message } from './WorkspaceUi';
import type { NativeHost } from './NativeExtension';
export class CollectorView implements vscode.WebviewViewProvider {
    constructor(private readonly host: NativeHost) {
    }
    resolveWebviewView(view: vscode.WebviewView): void {
        const w = view.webview;
        w.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.host.context.extensionUri, 'media')] };
        const script = w.asWebviewUri(vscode.Uri.joinPath(this.host.context.extensionUri, 'media', 'collector.js'));
        const css = w.asWebviewUri(vscode.Uri.joinPath(this.host.context.extensionUri, 'media', 'collector.css'));
        const icon=(id:'patch'|'edit'|'collect'|'commit'|'discard')=>`<img class="icon dark" alt="" src="${w.asWebviewUri(this.host.icons.resolve(id).dark)}"><img class="icon light" alt="" src="${w.asWebviewUri(this.host.icons.resolve(id).light)}">`;
        w.html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${w.cspSource}; style-src ${w.cspSource}; script-src ${w.cspSource};"><link rel="stylesheet" href="${css}"></head><body><div class="modes"><button id="patchMode" title="Finish or discard active edit session">${icon('patch')}Patch Mode</button><button id="editMode">${icon('edit')}Edit Mode</button></div><section id="patchPanel"><label for="include">Include also</label><textarea id="include" rows="1"></textarea><label for="exclude">Exclude pattern</label><textarea id="exclude" rows="1"></textarea><button id="collect">${icon('collect')}Collect</button></section><section id="editPanel" hidden><label for="commitTitle">Commit message</label><input id="commitTitle" placeholder="Describe changes"><button id="finish">${icon('commit')}Commit &amp; Finish</button><button id="discard" class="danger">${icon('discard')}Discard Changes</button></section><p id="status" role="status"></p><script src="${script}"></script></body></html>`;
        this.host.webviews.add(w);
        view.onDidDispose(()=>this.host.webviews.delete(w));
        this.host.context.subscriptions.push(w.onDidReceiveMessage(async (value: unknown) => {
            try {
                const o = obj(value);
                if (o.type === 'ready') {
                    await w.postMessage({ type: 'settings', ...this.host.settings() });
                    await this.host.publishMode();
                    return;
                }
                if (o.type === 'startEdit' || o.type === 'finishEdit' || o.type === 'discardEdit') { await this.host.edit(o.type, o.type==='finishEdit'?str(o.title):undefined); return; }
                if (o.type === 'settings' || o.type === 'collect') {
                    const settings = { includeAlso: str(o.includeAlso), excludePattern: str(o.excludePattern) };
                    await this.host.saveSettings(settings);
                    if (o.type === 'collect') {
                        await this.host.collect('zip', settings);
                    }
                }
            }
            catch (e) {
                void vscode.window.showErrorMessage(message(e));
            }
            finally {
                await this.host.publishMode();
            }
        }));
    }
}
