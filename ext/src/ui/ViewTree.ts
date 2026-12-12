import * as vscode from 'vscode';
import { Root, Node, Mode, roots, history, dirty, message } from './WorkspaceUi';
import type { NativeHost } from './NativeExtension';
import { compare, obj } from '../native/model';
import { PatchImporter } from '../native/patchImport';
import { results } from '../native/verification';
export class ViewTree implements vscode.TreeDataProvider<Node>, vscode.Disposable {
    private readonly emitter = new vscode.EventEmitter<Node | undefined>();
    readonly onDidChangeTreeData = this.emitter.event;
    constructor(readonly mode: Mode, private readonly host: NativeHost) {
    }
    refresh(): void {
        this.emitter.fire(undefined);
    }
    dispose(): void {
        this.emitter.dispose();
    }
    getTreeItem(n: Node): vscode.TreeItem {
        switch (n.type) {
            case 'root': return new vscode.TreeItem(n.root.name, vscode.TreeItemCollapsibleState.Expanded);
            case 'message': return new vscode.TreeItem(n.text);
            case 'import': { const item=new vscode.TreeItem('Drop JSON / ZIP here or Browse'); item.iconPath=this.host.icons.resolve('import'); item.command={command:'faktorAi.importFiles',title:'Import patch files',arguments:[n]}; return item; }
            case 'patch': {
                const key=this.host.key(n.root,n.name), p = this.host.plans.get(key), error=this.host.patchErrors.get(key);
                const item = new vscode.TreeItem(p?.patch.title ?? (n.name.startsWith('inbox/') ? `Imported patch ${n.name.split('/')[1]?.slice(0,8)}` : n.name), vscode.TreeItemCollapsibleState.Collapsed);
                item.id=key;
                item.contextValue = this.host.isEditing(n.root)?'faktorPatchBlocked':'faktorPatch';
                item.iconPath = this.host.icons.resolve(this.host.applied.has(key)?'ready':error ? (error.includes('STALE_PROJECT')?'stale':'failed') : p ? (p.patch.baseProjectSha256?'ready':'pending') : 'patch');
                item.description = this.host.applied.has(key)?'Applied':error ? (error.includes('STALE_PROJECT')?'Stale':'Preview failed') : p ? `${p.patch.baseProjectSha256 ? 'Preview ready' : 'Legacy: preview only'} · ${p.changes.length} changes` : 'Expand to preview';
                item.tooltip=error??n.name;
                return item;
            }
            case 'change': {
                const item = new vscode.TreeItem(n.change.path);
                item.description = !n.change.before ? 'Added' : !n.change.after ? 'Deleted' : 'Modified';
                item.iconPath = this.host.icons.resolve(!n.change.before?'added':!n.change.after?'deleted':'modified');
                item.command = { command: 'faktorAi.openDiff', title: 'Open Diff', arguments: [n] };
                return item;
            }
            case 'checkpoint': {
                const item = new vscode.TreeItem(n.checkpoint.title, vscode.TreeItemCollapsibleState.Collapsed);
                item.description = (n.current ? 'Current · ' : '') + n.checkpoint.kind + ' · ' + n.checkpoint.id.slice(0, 8);
                item.contextValue = this.host.isEditing(n.root)?'faktorCheckpointBlocked':'faktorCheckpoint';
                item.id=this.host.key(n.root,n.checkpoint.id);
                item.iconPath = this.host.icons.resolve(n.current?'current':n.checkpoint.kind==='manual'?'edit':n.checkpoint.kind==='patch'?'patch':'initial');
                item.tooltip = `${n.checkpoint.createdAt}\n${n.checkpoint.id}`;
                return item;
            }
            case 'result': {
                const item = new vscode.TreeItem(String(n.value.profileId ?? 'Verification'));
                item.description = String(n.value.status ?? '')+(n.value.stale?' · Historical':'');
                item.iconPath=this.host.icons.resolve(n.value.stale?'pending':n.value.status==='passed'?'ready':n.value.status==='failed'?'failed':'verification');
                item.command = { command: 'faktorAi.showResult', title: 'Show result', arguments: [n] };
                return item;
            }
        }
    }
    async getChildren(n?: Node): Promise<Node[]> {
        if (!n)
            return roots().map(root => ({ type: 'root', root }));
        try {
            if (n.type === 'patch') {
                if(this.host.applied.has(this.host.key(n.root,n.name)))return [{type:'message',text:'Applied — use History to review changes'}];
                const p = this.host.plans.get(this.host.key(n.root,n.name)) ?? await this.host.preview(n.root, n.name);
                return p.changes.length ? p.changes.map(change => ({ type: 'change', root: n.root, change, label: p.patch.title })) : [{ type: 'message', text: 'No changes' }];
            }
            if (n.type === 'checkpoint') {
                const h = history(n.root), s = await h.state(), children = (await h.list()).filter(c => c.parentIds.includes(n.checkpoint.id));
                return children.map(checkpoint => ({ type: 'checkpoint', root: n.root, checkpoint, current: checkpoint.id === s.current }));
            }
            if (n.type !== 'root')
                return [];
            const root = n.root, h = history(root);
            if (this.mode === 'patches') {
                await this.host.syncState(root);
                const names=await new PatchImporter(h.ws).names();
                return [{type:'import',root},...names.map((name):Node=>({type:'patch',root,name}))];
            }
            if (this.mode === 'history') {
                const s = await this.host.syncState(root);
                return (await h.list()).filter(c => !c.parentIds.length).map(checkpoint => ({ type: 'checkpoint', root, checkpoint, current: s.current === checkpoint.id }));
            }
            if (this.mode === 'results') {
                const state=await h.state(), live=await this.host.scan(root);
                return (await results(h)).map(value=>{const v=obj(value);return {type:'result',root,value:{...v,stale:v.checkpointId!==state.current||v.projectSha256!==live.id}};});
            }
            const base = await h.currentSnapshot();
            if (!base)
                return [{ type: 'message', text: 'Collect or commit to initialize history' }];
            if (this.host.busy.has(root.uri.toString()) || dirty(root))
                return [{ type: 'message', text: 'Save files / wait for operation, then refresh' }];
            const live = await this.host.scan(root);
            return compare(base, live).map(change => ({ type: 'change', root, change, label: 'Local changes' }));
        }
        catch (e) {
            return [{ type: 'message', text: message(e) }];
        }
    }
}
