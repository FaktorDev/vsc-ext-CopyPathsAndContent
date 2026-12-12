import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { chooseRoot, ensureSaved, relative } from '../core/WorkspaceService';
import { excluded } from '../native/filesystem';
import { collect, patterns } from '../native/collector';
import { Plan, patchIdentity } from '../native/patch';
import { Snapshot, HistoryState, compare, obj } from '../native/model';
import { profiles, results, verify } from '../native/verification';
import { PatchImporter } from '../native/patchImport';
import { ScanCache } from '../native/workspaceCache';
import { IconRegistry } from './IconRegistry';
import { PatchDragAndDrop, DroppedPatch } from './PatchDragAndDrop';
import { Root, Node, Settings, roots, history, message, guard, dirty } from './WorkspaceUi';
import { DiffDocuments } from './DiffDocuments';
import { CollectorView } from './CollectorView';
import { ViewTree } from './ViewTree';
export class NativeHost implements vscode.Disposable {
    readonly plans = new Map<string, Plan>();
    readonly patchErrors=new Map<string,string>();
    readonly webviews=new Set<vscode.Webview>();
    readonly icons:IconRegistry;
    private readonly scans=new ScanCache();
    private readonly states=new Map<string,HistoryState>();
    readonly applied=new Set<string>();
    private readonly pendingRoots=new Map<string,Root>();
    private readonly pendingInbox=new Map<string,{root:Root;name:string}>();
    private readonly status:vscode.StatusBarItem;
    private generation=0;
    private modeGeneration=0;
    private flushing=false;
    private activeRoot:Root|undefined;
    async scan(root:Root):Promise<Snapshot> { return this.scans.read(root.uri.toString(),()=>history(root).ws.scan()); }
    isEditing(root:Root):boolean {return !!this.states.get(root.uri.toString())?.editSession;}
    private async readState(root:Root):Promise<HistoryState> {
        const state=await history(root).state(); this.states.set(root.uri.toString(),state); return state;
    }
    async publishMode():Promise<void> {
        const generation=++this.modeGeneration;
        const root=this.activeRoot && roots().some(r=>r.uri.toString()===this.activeRoot?.uri.toString()) ? this.activeRoot : roots()[0];
        try {
            const state=root?await this.readState(root):null, editing=!!state?.editSession, recovery=root?!!await history(root).journal():false;
            if(generation!==this.modeGeneration)return;
            const text=recovery?'Recovery required':editing?'Edit Mode':'Patch Mode';
            this.status.text=`$(${recovery?'warning':editing?'edit':'file-code'}) Faktor AI: ${text}`;
            this.status.tooltip=root?root.name:'Open a project'; this.status.show();
            for(const w of this.webviews)void w.postMessage({type:'mode',editing,busy:this.busy.size>0,recovery,root:root?.name??'',checkpoint:state?.current?.slice(0,8)??''});
        }catch(e){for(const w of this.webviews)void w.postMessage({type:'error',message:message(e)});}
    }
    private async selectedRoot():Promise<Root|undefined>{if(this.activeRoot&&roots().some(r=>r.uri.toString()===this.activeRoot?.uri.toString()))return this.activeRoot;const root=await chooseRoot();this.activeRoot=root;return root;}
    async edit(action:'startEdit'|'finishEdit'|'discardEdit',title?:string):Promise<void>{
        const r=await this.selectedRoot(); if(!r||!await ensureSaved(r))return; this.activeRoot=r; guard(r);
        const h=history(r), state=await h.state(), live=await h.ws.scan();
        if(action==='startEdit') {
            if(state.editSession){await this.publishMode();return;}
            const base=await h.currentSnapshot(state); let capture=false;
            if(base&&base.id!==live.id){capture=await vscode.window.showWarningMessage('Save existing manual changes before starting edit?',{modal:true},'Save and Edit')==='Save and Edit';if(!capture)return;}
            await this.operation(r,()=>h.startEdit(live.id,capture,()=>guard(r)));
        }else{
            const session=state.editSession;if(!session)throw new Error('No active edit session');
            if(action==='finishEdit'){
                const msg=title?.trim()||await vscode.window.showInputBox({prompt:'Manual checkpoint message'});if(!msg?.trim())return;
                await this.operation(r,()=>h.finishEdit(session.id,msg,live.id,()=>guard(r)));
            }else{
                const count=compare(await h.getSnapshot(session.baseSnapshotId),live).length;
                if(await vscode.window.showWarningMessage(`Discard ${count} tracked changes and restore edit-session base?`,{modal:true},'Discard')!=='Discard')return;
                await this.operation(r,()=>h.discardEdit(session.id,live.id,()=>guard(r)));
            }
        }
    }
    async importFiles(target:Node|undefined, files:readonly DroppedPatch[], token?:vscode.CancellationToken):Promise<void>{
        const r=target&&'root' in target?target.root:await chooseRoot();if(!r)return;if(!vscode.workspace.isTrusted)throw new Error('Trust workspace first');this.activeRoot=r;
        const importer=new PatchImporter(history(r).ws), imported:string[]=[], failures:string[]=[];
        const abort=new AbortController(), sub=token?.onCancellationRequested(()=>abort.abort());
        if(token?.isCancellationRequested)abort.abort();
        try {
            await this.operation(r,async()=>{for(const f of files){if(abort.signal.aborted)break;try{const result='uri' in f?await importer.importFile(f.uri.fsPath,abort.signal):await importer.importBytes(f.filename,f.bytes,abort.signal);imported.push(result.name);}catch(e){failures.push(`${f.filename}: ${message(e)}`);}}},false);
            // Preview is best-effort, never an apply; imports remain available on conflicts.
            if(!dirty(r) && !(await history(r).journal()))for(const name of imported){if(abort.signal.aborted)break;try{await this.preview(r,name);}catch{/* status retained */}}
            this.trees.forEach(t=>t.refresh());
            if(failures.length)void vscode.window.showErrorMessage(`Imported ${imported.length}; ${failures.join('; ')}`);else if(imported.length)void vscode.window.showInformationMessage(`Imported ${imported.length} patch(es). Review before Apply.`);
        }finally{sub?.dispose();}
    }
    readonly busy = new Set<string>();
    readonly diff = new DiffDocuments();
    private readonly trees: ViewTree[] = [];
    private watchers: vscode.Disposable[] = [];
    private timer: ReturnType<typeof setTimeout> | undefined;
    constructor(readonly context: vscode.ExtensionContext) {
        this.icons=new IconRegistry(context.extensionUri);
        this.status=vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 20);
    }
    key(root: Root, name: string): string {
        return root.uri.toString() + '|' + name;
    }
    settings(): Settings {
        const key='collector:'+(this.activeRoot??roots()[0])?.uri.toString();return this.context.workspaceState.get<Settings>(key,this.context.workspaceState.get<Settings>('collector', { includeAlso: '', excludePattern: '*.png\n*.jpg' }));
    }
    async saveSettings(s: Settings): Promise<void> {
        await this.context.workspaceState.update('collector:'+(this.activeRoot??roots()[0])?.uri.toString(), s);
    }
    async syncState(root:Root):Promise<HistoryState>{return this.readState(root);}
    private refreshTrees():void{this.trees.forEach(t=>t.refresh());void this.publishMode();}
    refresh(root?:Root): void {
        this.generation++;
        if(root){const prefix=root.uri.toString()+'|';for(const key of this.plans.keys())if(key.startsWith(prefix))this.plans.delete(key);for(const key of this.patchErrors.keys())if(key.startsWith(prefix))this.patchErrors.delete(key);for(const key of this.applied)if(key.startsWith(prefix))this.applied.delete(key);this.scans.invalidate(root.uri.toString());}
        else {this.plans.clear();this.patchErrors.clear();this.applied.clear();this.scans.invalidate();}
        this.refreshTrees();
    }
    private schedule(root:Root,name?:string):void {
        if(name){const key=this.key(root,name);this.plans.delete(key);this.patchErrors.delete(key);this.applied.delete(key);this.pendingInbox.set(key,{root,name});}
        else {this.pendingRoots.set(root.uri.toString(),root);this.scans.invalidate(root.uri.toString());}
        clearTimeout(this.timer);this.timer=setTimeout(()=>{void this.flushChanges();},500);
    }
    private async flushChanges():Promise<void>{
        if(this.flushing)return;this.flushing=true;try{
        for(const [key,r] of this.pendingRoots)if(!this.busy.has(key)){this.pendingRoots.delete(key);this.refresh(r);}
        for(const [key,p] of this.pendingInbox){if(this.busy.has(p.root.uri.toString()))continue;this.pendingInbox.delete(key);try{if(!dirty(p.root))await this.preview(p.root,p.name);}catch{/* status shown */}}
        this.refreshTrees();
        }finally{this.flushing=false;if(this.pendingRoots.size||this.pendingInbox.size){clearTimeout(this.timer);this.timer=setTimeout(()=>{void this.flushChanges();},500);}}
    }
    watch(): void {
        this.watchers.forEach(w => w.dispose());
        this.watchers = [];
        this.pendingRoots.clear();this.pendingInbox.clear();
        for (const root of roots()) {
            const add=(pattern:string,change:(u:vscode.Uri)=>void)=>{const w=vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root,pattern));this.watchers.push(w,w.onDidCreate(change),w.onDidChange(change),w.onDidDelete(change));};
            add('.patch/*.json',u=>{const p=relative(root,u);if(p!=='.patch/settings.json')this.schedule(root,p.slice(7));});
            add('.patch/inbox/**',u=>{const p=relative(root,u),match=/^\.patch\/inbox\/([a-f0-9]{64})(?:\/|$)/.exec(p);if(match?.[1])this.schedule(root,`inbox/${match[1]}/patch.json`);});
            add('.patch/files/**',()=>this.schedule(root));
            add('.patch/history/state.json',()=>this.schedule(root));
            add('.patch/transactions/active.json',()=>this.schedule(root));
            add('**/*',u=>{const p=relative(root,u);if(!excluded(p))this.schedule(root);});
        }
        this.refresh();
    }
    dispose(): void {
        clearTimeout(this.timer);
        this.watchers.forEach(w => w.dispose());
        this.trees.forEach(t => t.dispose());
        this.diff.dispose(); this.status.dispose(); this.webviews.clear();
    }
    async operation<T>(root: Root, fn: () => Promise<T>, refresh = true): Promise<T> {
        const k = root.uri.toString();
        if (this.busy.has(k))
            throw new Error('Workspace operation in progress');
        this.busy.add(k); if(refresh)this.activeRoot=root; void this.publishMode();
        try {
            return await fn();
        }
        finally {
            this.busy.delete(k);
            if (refresh) this.refresh(root); else void this.publishMode();
        }
    }
    async preview(root: Root, name: string): Promise<Plan> {
        guard(root); const key=this.key(root,name), generation=this.generation;
        try {
            const p=await this.operation(root, async()=>{const h=history(root), source=await new PatchImporter(h.ws).source(name), state=await h.state();
                if(state.current){const current=await h.checkpoint(state.current);if(current.patchSha256 && current.patchSha256===await patchIdentity(h.ws,source.raw,source.payload) && (await h.ws.scan()).id===current.snapshotId){this.applied.add(key);throw new Error('ALREADY_APPLIED: use History to review this checkpoint');}}
                this.applied.delete(key);return h.preview(source.raw,source.payload);},false);
            if(generation===this.generation){this.plans.set(key,p);this.patchErrors.delete(key);} return p;
        }catch(e){this.patchErrors.set(key,message(e));throw e;}
    }
    async collect(format: 'zip' | 'markdown', settings = this.settings(), uri?: vscode.Uri, uris?: vscode.Uri[]): Promise<void> {
        const picked = uris?.length ? uris : uri ? [uri] : [];
        const root = picked.length ? await chooseRoot(picked[0]) : await this.selectedRoot();
        if (!root || !await ensureSaved(root))
            return;
        guard(root);
        if((await history(root).state()).editSession)throw new Error('Finish Edit Mode before Collect');
        await this.operation(root, async () => {
            const instruction = await fs.readFile(path.join(this.context.extensionPath, 'schemas/GPT_INSTRUCTIONS.md'), 'utf8'), schema = await fs.readFile(path.join(this.context.extensionPath, 'schemas/patch.v1.schema.json'), 'utf8');
            const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Collecting project context', cancellable: true }, async (_progress, token) => {
                const abort = new AbortController();
                const d = token.onCancellationRequested(() => abort.abort());
                try {
                    return await collect(history(root), { includeAlso: patterns(settings.includeAlso), excludePatterns: patterns(settings.excludePattern), format, ...(picked.length ? { selected: picked.map(u => relative(root, u)) } : {}), signal: abort.signal }, instruction, schema);
                }
                finally {
                    d.dispose();
                }
            });
            if (r.archivePath) {
                const choice = await vscode.window.showInformationMessage(`Collected ${r.fileCount}; skipped ${r.skipped}. SHA ${r.snapshot.id.slice(0, 12)}`, 'Reveal ZIP', 'Copy path');
                if (choice === 'Reveal ZIP')
                    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(r.archivePath));
                else if (choice === 'Copy path')
                    await vscode.env.clipboard.writeText(r.archivePath);
            }
            else if (r.text !== undefined) {
                await vscode.env.clipboard.writeText(r.text);
                void vscode.window.showInformationMessage(`Copied ${r.fileCount} files`);
            }
        });
    }
    async apply(n: Node): Promise<void> {
        if (n?.type !== 'patch')
            return;
        if(this.applied.has(this.key(n.root,n.name)))throw new Error('Patch already applied to the current checkpoint');
        if((await history(n.root).state()).editSession)throw new Error('Finish or discard Edit Mode before Apply');
        if (!await ensureSaved(n.root))
            return;
        guard(n.root);
        let p = this.plans.get(this.key(n.root, n.name));
        if (!p) {
            p = await this.preview(n.root, n.name);
            if (p.changes.length) {
                const first = p.changes[0];
                if (first)
                    await this.diff.open(n.root, first, p.patch.title);
            }
            void vscode.window.showInformationMessage('Preview prepared; review changes, then select Apply again.');
            return;
        }
        if (!p.patch.baseProjectSha256)
            throw new Error('Legacy patch is preview only; collect again');
        if (await vscode.window.showWarningMessage(`Apply ${p.patch.title} (${p.changes.length} changes)?`, { modal: true }, 'Apply') !== 'Apply')
            return;
        const h = history(n.root), current = await h.currentSnapshot();
        let capture = false;
        if (current && current.id !== p.before.id) {
            capture = await vscode.window.showWarningMessage('Save existing manual changes as checkpoint first?', { modal: true }, 'Save and Apply') === 'Save and Apply';
            if (!capture)
                return;
        }
        const plan = p;
        await this.operation(n.root, async () => {
            guard(n.root);
            const source=await new PatchImporter(h.ws).source(n.name);
            await h.apply(source.raw, plan.planSha256, capture, () => guard(n.root),source.payload);
        });
        this.applied.add(this.key(n.root,n.name));this.refreshTrees();
        void vscode.window.showInformationMessage('Patch applied; checkpoint created.');
    }
    async restore(root: Root, id: string): Promise<void> {
        if (!await ensureSaved(root))
            return;
        guard(root);
        const h = history(root), base = await h.ws.scan(), current = await h.currentSnapshot();
        let capture = false;
        if (current?.id !== base.id) {
            capture = await vscode.window.showWarningMessage('Save manual changes before restore?', { modal: true }, 'Save and Restore') === 'Save and Restore';
            if (!capture)
                return;
        }
        if (await vscode.window.showWarningMessage(`Restore checkpoint ${id.slice(0, 8)}?`, { modal: true }, 'Restore') !== 'Restore')
            return;
        await this.operation(root, () => h.restore(id, base.id, capture, () => guard(root)));
    }
    register(): void {
        const c = this.context;
        const reg = (id: string, fn: (...args: never[]) => unknown) => c.subscriptions.push(vscode.commands.registerCommand(id, async (...args: never[]) => {
            try {
                await fn(...args);
            }
            catch (e) {
                void vscode.window.showErrorMessage(message(e));
            }
        }));
        for (const mode of ['patches', 'history', 'changes', 'results'] as const) {
            const t = new ViewTree(mode, this);
            this.trees.push(t);
            if(mode==='patches')c.subscriptions.push(vscode.window.createTreeView('faktorAi.patches',{treeDataProvider:t,dragAndDropController:new PatchDragAndDrop<Node>((target,files,token)=>this.importFiles(target,files,token)),showCollapseAll:true}));
            else c.subscriptions.push(vscode.window.registerTreeDataProvider('faktorAi.' + mode, t));
        }
        c.subscriptions.push(vscode.window.registerWebviewViewProvider('faktorAi.context', new CollectorView(this)), vscode.workspace.registerTextDocumentContentProvider('faktor-preview', this.diff), vscode.workspace.onDidCloseTextDocument(d => {
            if (d.uri.scheme === 'faktor-preview')
                this.diff.forget(d.uri);
        }), vscode.workspace.onDidChangeWorkspaceFolders(() => this.watch()), vscode.workspace.onDidSaveTextDocument(d => {
            if (d.uri.scheme === 'file') {const root=vscode.workspace.getWorkspaceFolder(d.uri);if(root&&!excluded(relative(root,d.uri)))this.schedule(root);}
        }));
        this.watch();
        reg('faktorAi.collectFull', () => this.collect('zip'));
        reg('faktorAi.collectSelected', (uri?: vscode.Uri, uris?: vscode.Uri[]) => this.collect('markdown', this.settings(), uri, uris));
        reg('faktorAi.collectMarkdown', () => this.collect('markdown'));
        reg('faktorAi.collectTree', async () => {
            const r = await chooseRoot();
            if (r) {
                const s = await history(r).ws.scan();
                await vscode.env.clipboard.writeText(s.entries.map(e => e.path).join('\n'));
            }
        });
        reg('faktorAi.refreshPatches', () => this.refresh());
        reg('faktorAi.previewPatch', async (n: Node) => {
            if (n?.type !== 'patch' || !await ensureSaved(n.root))
                return;
            const p = await this.preview(n.root, n.name);
            const pick = await vscode.window.showQuickPick(p.changes.map(change => ({ label: change.path, change })), { placeHolder: p.patch.title });
            if (pick)
                await this.diff.open(n.root, pick.change, p.patch.title);
        });
        reg('faktorAi.openDiff', async (n: Node) => {
            if (n?.type === 'change')
                await this.diff.open(n.root, n.change, n.label);
        });
        reg('faktorAi.applyPatch', (n: Node) => this.apply(n));
        reg('faktorAi.openPatchFile',async(n:Node)=>{if(n?.type!=='patch')return;const file=await history(n.root).ws.internal(n.name);await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(file)));});
        reg('faktorAi.removeIncomingPatch',async(n:Node)=>{if(n?.type!=='patch')return;if(await vscode.window.showWarningMessage('Archive this incoming patch? Existing checkpoints are unaffected.',{modal:true},'Archive')!=='Archive')return;await this.operation(n.root,()=>new PatchImporter(history(n.root).ws).archive(n.name));});
        reg('faktorAi.importFiles',async(n?:Node)=>{
            const uris=await vscode.window.showOpenDialog({canSelectFiles:true,canSelectFolders:false,canSelectMany:true,filters:{'Faktor AI Patches':['json','zip']}});
            if(uris)await this.importFiles(n,uris.filter(u=>u.scheme==='file').map(uri=>({filename:uri.path.split('/').pop()??'patch.json',uri})));
        });
        reg('faktorAi.importClipboard', async () => {
            let raw=(await vscode.env.clipboard.readText()).trim();
            const match=/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(raw); if(match?.[1])raw=match[1];
            await this.importFiles(undefined,[{filename:'clipboard.json',bytes:Buffer.from(raw)}]);
        });
        reg('faktorAi.selectWorkspace',async()=>{const r=await chooseRoot();if(r){this.activeRoot=r;await this.publishMode();for(const w of this.webviews)void w.postMessage({type:'settings',...this.settings()});}});
        reg('faktorAi.startEdit',()=>this.edit('startEdit'));
        reg('faktorAi.finishEdit',()=>this.edit('finishEdit'));
        reg('faktorAi.discardEdit',()=>this.edit('discardEdit'));
        reg('faktorAi.commitChanges', async () => {
            const r = await chooseRoot();
            if (!r || !await ensureSaved(r))
                return;
            const h = history(r), s = await h.ws.scan();
            if((await h.state()).editSession){await this.edit('finishEdit');return;}
            const title = await vscode.window.showInputBox({ prompt: 'Local checkpoint message (not Git)' });
            if (title?.trim())
                await this.operation(r, () => h.commit(title, s.id));
        });
        reg('faktorAi.restoreCheckpoint', async (n: Node) => {
            if (n?.type === 'checkpoint')
                await this.restore(n.root, n.checkpoint.id);
        });
        reg('faktorAi.compareCheckpoint', async (n: Node) => {
            if (n?.type !== 'checkpoint')
                return;
            const h = history(n.root), list = await h.list(), p = await vscode.window.showQuickPick(list.filter(c => c.id !== n.checkpoint.id).map(c => ({ label: c.title, description: c.id.slice(0, 8), c })));
            if (!p)
                return;
            const changes = compare(await h.getSnapshot(p.c.snapshotId), await h.getSnapshot(n.checkpoint.snapshotId));
            const f = await vscode.window.showQuickPick(changes.map(change => ({ label: change.path, change })));
            if (f)
                await this.diff.open(n.root, f.change, 'History comparison');
        });
        for (const dir of ['undo', 'redo'] as const)
            reg('faktorAi.' + dir, async () => {
                const r = await chooseRoot();
                if (!r)
                    return;
                const h = history(r), s = await h.state(), list = await h.list(), current = list.find(c => c.id === s.current);
                if (!current)
                    return;
                const options = dir === 'undo' ? list.filter(c => current.parentIds.includes(c.id)) : list.filter(c => c.parentIds.includes(current.id));
                if (options.length === 1 && options[0])
                    await this.restore(r, options[0].id);
                else if (options.length) {
                    const p = await vscode.window.showQuickPick(options.map(c => ({ label: c.title, c })));
                    if (p)
                        await this.restore(r, p.c.id);
                }
            });
        reg('faktorAi.recover', async () => {
            const r = await chooseRoot();
            if (!r || !await ensureSaved(r))
                return;
            if (await vscode.window.showWarningMessage('Recover interrupted transaction? Close other project windows first.', { modal: true }, 'Recover') === 'Recover')
                await this.operation(r, () => history(r).recover(() => guard(r)));
        });
        reg('faktorAi.runVerification', async () => {
            const r = await chooseRoot();
            if (!r || !await ensureSaved(r))
                return;
            const config = vscode.workspace.getConfiguration('faktorAi', r.uri).get<unknown>('verificationProfiles', []);
            const p = await vscode.window.showQuickPick(profiles(config).map(p => ({ label: p.title, description: [p.executable, ...p.args].join(' '), p })));
            if (!p)
                return;
            if (await vscode.window.showWarningMessage(`Run ${p.description}?`, { modal: true }, 'Run') !== 'Run')
                return;
            const result = await this.operation(r, () => verify(history(r), p.p));
            void vscode.window.showInformationMessage(`Verification: ${result.status}`);
        });
        reg('faktorAi.showResult', async (n: Node) => {
            if (n?.type === 'result') {
                const doc = await vscode.workspace.openTextDocument({ language: 'json', content: JSON.stringify(n.value, null, 2) });
                await vscode.window.showTextDocument(doc);
            }
        });
        reg('faktorAi.copyResult', async () => {
            const r = await chooseRoot();
            if (!r)
                return;
            guard(r);
            const h = history(r), s = await h.state(), live = await h.ws.scan(), base = await h.currentSnapshot();
            const diagnostics = vscode.languages.getDiagnostics().filter(([uri]) => vscode.workspace.getWorkspaceFolder(uri)?.uri.toString() === r.uri.toString()).flatMap(([uri, ds]) => ds.map(d => ({ path: relative(r, uri), line: d.range.start.line + 1, message: d.message, code: d.code, severity: d.severity })));
            await vscode.env.clipboard.writeText(JSON.stringify({ version: 1, type: 'patch-result', checkpointId: s.current, projectSha256: live.id, hasLocalChanges: base?.id !== live.id, mode:s.editSession?'edit':'patch', verification: (await results(h)).filter(v => obj(v).projectSha256 === live.id), diagnostics }, null, 2));
        });
    }
}
export function activateNative(context: vscode.ExtensionContext): void {
    const host = new NativeHost(context);
    context.subscriptions.push(host);
    host.register();
}
