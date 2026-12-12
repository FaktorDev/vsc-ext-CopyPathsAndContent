import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Workspace, validPath, missing, atomicWrite } from './filesystem';
import { hash, isHash, obj, array, str, ordinal, strictJson } from './model';
import { decode, parsePatch, PayloadSource } from './patch';
import { readPatchZip, MAX_PACKAGE } from './zipReader';
export interface PayloadEntry { readonly path: string; readonly sha256: string; readonly size: number }
export interface PackageManifest {
    readonly version: 1; readonly packageId: string; readonly patchId: string; readonly title: string;
    readonly originalFilename: string; readonly importedAt: string; readonly format: 'json' | 'zip';
    readonly patchDocumentSha256: string; readonly payloads: readonly PayloadEntry[];
}
export interface InboxSource { readonly name: string; readonly raw: string; readonly payload?: PayloadSource }
export interface ImportResult { readonly name: string; readonly manifest: PackageManifest; readonly duplicate: boolean }
const identity = (jsonHash: string, payloads: readonly PayloadEntry[]) => hash(JSON.stringify(['faktor-package-v1',jsonHash,payloads.map(p=>[p.path,p.size,p.sha256])]));
export async function readBounded(file: string, max: number): Promise<Buffer> {
    const h = await fs.open(file,'r');
    try {
        const st = await h.stat();
        if (!st.isFile() || st.size > max) throw new Error('File size/type limit');
        const b = Buffer.alloc(st.size + 1);
        let pos = 0;
        while (pos < b.length) { const r = await h.read(b,pos,b.length-pos,pos); if (!r.bytesRead) break; pos+=r.bytesRead; }
        if(pos!==st.size) throw new Error('File changed while reading');
        return b.subarray(0,pos);
    } finally { await h.close(); }
}
export class PatchImporter {
    constructor(private readonly ws: Workspace) {}
    async importFile(filename: string, signal?: AbortSignal): Promise<ImportResult> {
        return this.importBytes(path.basename(filename),await readBounded(filename,MAX_PACKAGE),signal);
    }
    async importBytes(filename: string, bytes: Uint8Array, signal?: AbortSignal): Promise<ImportResult> {
        signal?.throwIfAborted();
        const format = /\.zip$/i.test(filename) ? 'zip' : /\.json$/i.test(filename) ? 'json' : null;
        if (!format) throw new Error('Only JSON or ZIP patch files are supported');
        if (bytes.length > (format==='json'?16*1024*1024:MAX_PACKAGE)) throw new Error('Patch package size limit');
        const files = format==='zip' ? readPatchZip(bytes,signal) : new Map([['patch.json',Buffer.from(bytes)]]);
        const json = files.get('patch.json'); if (!json) throw new Error('Missing patch.json');
        const raw=decode(json).text, patch=parsePatch(raw);
        const refs = new Set(patch.ops.flatMap(o=>'source' in o && 'contentFile' in o.source?[o.source.contentFile]:[]));
        const payloads: PayloadEntry[]=[];
        for (const [name,b] of files) if(name!=='patch.json') {
            if(!refs.has(name)) throw new Error(`Unreferenced payload: ${name}`);
            payloads.push({path:name,sha256:hash(b),size:b.length});
        }
        for(const ref of refs) if(!files.has(ref)) throw new Error(`Missing payload ${ref}; import a ZIP containing it`);
        payloads.sort((a,b)=>ordinal(a.path,b.path));
        const patchDocumentSha256=hash(json), packageId=identity(patchDocumentSha256,payloads), name=`inbox/${packageId}/patch.json`;
        const manifest: PackageManifest={version:1,packageId,patchId:patch.id,title:patch.title,originalFilename:path.basename(filename),importedAt:new Date().toISOString(),format,patchDocumentSha256,payloads};
        await this.ws.mkdirInternal('inbox');
        const target=await this.ws.internal(`inbox/${packageId}`);
        let exists=false;try {await fs.lstat(target);exists=true;}catch(e){if(!missing(e))throw e;}
        if(exists){await this.source(name);return {name,manifest,duplicate:true};}
        const stage=`import-staging/${randomUUID()}`;
        const stagePath=await this.ws.mkdirInternal(stage);
        try {
            for(const [p,b] of files) {
                signal?.throwIfAborted(); validPath(p);
                const dest=await this.ws.internal(`${stage}/${p}`); await fs.mkdir(path.dirname(dest),{recursive:true}); await atomicWrite(dest,b);
            }
            await this.ws.writeJson(`${stage}/manifest.json`,manifest);
            signal?.throwIfAborted();
            try { await fs.rename(stagePath,target); } catch(e) { // A concurrent import of identical content may have won.
                try {await this.source(name); return {name,manifest,duplicate:true};} catch {throw e;}
            }
            return {name,manifest,duplicate:false};
        } finally {await fs.rm(stagePath,{recursive:true,force:true});}
    }
    async names(): Promise<string[]> {
        const names: string[]=[];
        const read = async (p: string) => {try{return await fs.readdir(p,{withFileTypes:true});}catch(e){if(missing(e))return [];throw e;}};
        for(const e of await read(path.dirname(await this.ws.internal('settings.json')))) if(e.isFile() && e.name.endsWith('.json') && e.name!=='settings.json') names.push(e.name);
        for(const e of await read(await this.ws.internal('inbox'))) if(e.isDirectory() && isHash(e.name)) names.push(`inbox/${e.name}/patch.json`);
        return names.sort(ordinal);
    }
    async archive(name:string):Promise<void>{
        // Archive instead of deleting user inputs or history. Loose shared payloads stay untouched.
        let relative:string;
        if(name.includes('/')){const match=/^inbox\/([a-f0-9]{64})\/patch\.json$/.exec(name);if(!match?.[1])throw new Error('Invalid package path');relative=`inbox/${match[1]}`;}
        else {validPath(name);if(!name.endsWith('.json')||name==='settings.json')throw new Error('Invalid loose patch');relative=name;}
        const source=await this.ws.internal(relative), dir=await this.ws.mkdirInternal('archived-inbox');
        const dest=path.join(dir,randomUUID()+'-'+path.basename(relative));await fs.rename(source,dest);
    }
    async source(name: string): Promise<InboxSource> {
        if (!name.includes('/')) {
            validPath(name); if(!name.endsWith('.json')||name==='settings.json') throw new Error('Invalid loose patch');
            return {name,raw:decode(await readBounded(await this.ws.internal(name),16*1024*1024)).text};
        }
        const m=/^inbox\/([a-f0-9]{64})\/patch\.json$/.exec(name), id=m?.[1];
        if(!id)throw new Error('Invalid package path');
        const prefix=`inbox/${id}`, meta=obj(strictJson(decode(await readBounded(await this.ws.internal(`${prefix}/manifest.json`),2*1024*1024)).text));
        if(meta.version!==1 || meta.packageId!==id || !isHash(meta.patchDocumentSha256)) throw new Error('Invalid package manifest');
        const entries=array(meta.payloads).map(v=>{const o=obj(v), p=str(o.path); validPath(p); if(!p.startsWith('files/')||!isHash(o.sha256)||typeof o.size!=='number'||!Number.isSafeInteger(o.size)||o.size<0||o.size>8*1024*1024)throw new Error('Invalid payload manifest');return {path:p,sha256:o.sha256,size:o.size};});
        if(new Set(entries.map(e=>e.path.toLowerCase())).size!==entries.length || identity(meta.patchDocumentSha256,entries)!==id)throw new Error('Package identity mismatch');
        const json=await readBounded(await this.ws.internal(name),16*1024*1024);
        if(hash(json)!==meta.patchDocumentSha256)throw new Error('Imported patch changed; reimport it');
        const payload: PayloadSource=async p=>{const e=entries.find(e=>e.path===p);if(!e)throw new Error('Payload missing from package');const b=await readBounded(await this.ws.internal(`${prefix}/${p}`),8*1024*1024);if(b.length!==e.size||hash(b)!==e.sha256)throw new Error('Imported payload changed; reimport it');return b;};
        // Verify every member, including before duplicate admission.
        for(const e of entries) await payload(e.path);
        return {name,raw:decode(json).text,payload};
    }
}
