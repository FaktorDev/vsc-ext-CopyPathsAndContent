import { Snapshot } from './model';
// Read-only UI scan cache: never used as apply/restore authority.
export class ScanCache {
    private readonly pending = new Map<string,Promise<Snapshot>>();
    private readonly values = new Map<string,Snapshot>();
    private readonly generations = new Map<string,number>();
    invalidate(key?:string):void {
        if(key===undefined){for(const k of new Set([...this.pending.keys(),...this.values.keys()]))this.invalidate(k);return;}
        this.values.delete(key);this.generations.set(key,(this.generations.get(key)??0)+1);
    }
    async read(key:string, scan:()=>Promise<Snapshot>):Promise<Snapshot>{
        const current=this.values.get(key);if(current)return current;
        const old=this.pending.get(key);
        if(old){await old.catch(()=>undefined);return this.read(key,scan);}
        const generation=this.generations.get(key)??0;
        const promise=scan();this.pending.set(key,promise);
        try {
            const value=await promise;
            if(generation===(this.generations.get(key)??0)){this.values.set(key,value);return value;}
        }finally{if(this.pending.get(key)===promise)this.pending.delete(key);}
        return this.read(key,scan);
    }
}
