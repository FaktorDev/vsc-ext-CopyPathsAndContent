import * as vscode from 'vscode';
import { MAX_PACKAGE } from '../native/zipReader';
export type DroppedPatch = { readonly filename: string; readonly uri: vscode.Uri } | { readonly filename: string; readonly bytes: Uint8Array };
export class PatchDragAndDrop<T> implements vscode.TreeDragAndDropController<T> {
    readonly dragMimeTypes: string[] = [];
    readonly dropMimeTypes = ['files','text/uri-list'];
    constructor(private readonly accept: (target:T|undefined, files:readonly DroppedPatch[], token:vscode.CancellationToken)=>Promise<void>) {}
    async handleDrop(target:T|undefined, transfer:vscode.DataTransfer, token:vscode.CancellationToken):Promise<void> {
        try {
            const files:DroppedPatch[]=[];
            const seen = new Set<string>();
            for(const [,item] of transfer) {
                if(token.isCancellationRequested)return;
                const f=item.asFile(); if(!f)continue;
                if(f.uri?.scheme==='file') {
                    const key=f.uri.toString(); if(seen.has(key))continue; seen.add(key); files.push({filename:f.name,uri:f.uri});
                } else {
                    const b=await f.data(); if(b.length>MAX_PACKAGE)throw new Error('Dropped file exceeds 128 MiB'); files.push({filename:f.name,bytes:b});
                }
            }
            const uriList=transfer.get('text/uri-list');
            if(uriList) for(const line of (await uriList.asString()).split(/\r?\n/)) {
                if(!line.trim()||line.startsWith('#'))continue;
                const u=vscode.Uri.parse(line.trim(),true); if(u.scheme!=='file'||seen.has(u.toString()))continue;
                seen.add(u.toString());files.push({filename:u.path.split('/').pop()??'patch.json',uri:u});
            }
            if(!files.length)throw new Error('Drop a local JSON or ZIP file');
            await this.accept(target,files,token);
        } catch(e) {void vscode.window.showErrorMessage(e instanceof Error?e.message:String(e));}
    }
}
