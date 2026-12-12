import { inflateRawSync } from 'node:zlib';
import { validPath } from './filesystem';

export const MAX_PACKAGE = 128 * 1024 * 1024;
const MAX_JSON = 16 * 1024 * 1024, MAX_PAYLOAD = 8 * 1024 * 1024;
const table = Array.from({length: 256}, (_, n) => {
    for (let i = 0; i < 8; i++) n = (n & 1) ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
});
export function crc32(bytes: Uint8Array): number {
    let n = 0xffffffff;
    for (const b of bytes) n = (table[(n ^ b) & 255] ?? 0) ^ (n >>> 8);
    return (n ^ 0xffffffff) >>> 0;
}
// Deliberately bounded ZIP32 reader. No extraction into the filesystem.
export function readPatchZip(input: Uint8Array, signal?: AbortSignal): Map<string, Buffer> {
    const b = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
    if (b.length > MAX_PACKAGE || b.length < 22) throw new Error('ZIP size limit or truncated archive');
    const check = (p: number, n: number, limit = b.length) => {
        if (!Number.isSafeInteger(p) || p < 0 || n < 0 || p + n > limit) throw new Error('Truncated ZIP entry');
    };
    let end = -1;
    for (let p = b.length - 22; p >= Math.max(0, b.length - 65557); p--) {
        if (b.readUInt32LE(p) === 0x06054b50 && p + 22 + b.readUInt16LE(p + 20) === b.length) { end = p; break; }
    }
    if (end < 0) throw new Error('ZIP directory missing');
    const count = b.readUInt16LE(end + 10), size = b.readUInt32LE(end + 12), start = b.readUInt32LE(end + 16);
    if (b.readUInt16LE(end + 4) || b.readUInt16LE(end + 6) || b.readUInt16LE(end + 8) !== count || count > 2000 || start + size !== end) throw new Error('Unsupported ZIP directory (multi-disk/ZIP64/entry limit)');
    const result = new Map<string, Buffer>(), seen = new Set<string>(), ranges: [number, number][] = [];
    let p = start, total = 0;
    for (let i = 0; i < count; i++) {
        signal?.throwIfAborted();
        check(p, 46, end);
        if (b.readUInt32LE(p) !== 0x02014b50) throw new Error('Invalid ZIP central entry');
        const flags = b.readUInt16LE(p+8), method = b.readUInt16LE(p+10), crc = b.readUInt32LE(p+16), compressed = b.readUInt32LE(p+20), plain = b.readUInt32LE(p+24);
        const nameLength = b.readUInt16LE(p+28), extra = b.readUInt16LE(p+30), comment = b.readUInt16LE(p+32), attr = b.readUInt32LE(p+38), offset = b.readUInt32LE(p+42);
        check(p+46, nameLength+extra+comment, end);
        if (flags & ~(0x800 | 0x8 | 0x6) || (method !== 0 && method !== 8) || b.readUInt16LE(p+34)) throw new Error('Unsupported ZIP flags/method');
        const nameBytes = b.subarray(p+46,p+46+nameLength);
        const name = new TextDecoder('utf-8', {fatal:true}).decode(nameBytes);
        const dir = name.endsWith('/'), normalized = dir ? name.slice(0,-1) : name;
        validPath(normalized);
        const mode = (attr >>> 16) & 0xf000;
        if ((mode && mode !== (dir ? 0x4000 : 0x8000)) || (!dir && (attr & 0x10))) throw new Error('Unsupported ZIP entry type');
        if (seen.has(normalized.toLowerCase())) throw new Error('Duplicate ZIP entry');
        seen.add(normalized.toLowerCase());
        if (dir ? !(normalized === 'files' || normalized.startsWith('files/')) : !(name === 'patch.json' || name.startsWith('files/'))) throw new Error('ZIP must contain patch.json and files/ only');
        if (plain > (name === 'patch.json' ? MAX_JSON : MAX_PAYLOAD) || (dir && plain !== 0) || (total += plain) > MAX_PACKAGE) throw new Error('ZIP expanded size limit');
        check(offset, 30, start);
        if (b.readUInt32LE(offset) !== 0x04034b50 || b.readUInt16LE(offset+6) !== flags || b.readUInt16LE(offset+8) !== method) throw new Error('ZIP local header mismatch');
        const localName = b.readUInt16LE(offset+26), localExtra = b.readUInt16LE(offset+28), data = offset+30+localName+localExtra;
        check(offset+30, localName+localExtra, start); check(data, compressed, start);
        if (!b.subarray(offset+30,offset+30+localName).equals(nameBytes)) throw new Error('ZIP local filename mismatch');
        if (!(flags & 8) && (b.readUInt32LE(offset+14)!==crc || b.readUInt32LE(offset+18)!==compressed || b.readUInt32LE(offset+22)!==plain)) throw new Error('ZIP local size/CRC mismatch');
        let finish = data+compressed;
        if (flags & 8) {
            check(finish,12,start);
            if (b.readUInt32LE(finish) === 0x08074b50) finish += 4;
            check(finish,12,start);
            if(b.readUInt32LE(finish)!==crc || b.readUInt32LE(finish+4)!==compressed || b.readUInt32LE(finish+8)!==plain) throw new Error('ZIP descriptor mismatch');
            finish+=12;
        }
        ranges.push([offset,finish]);
        const chunk = b.subarray(data,data+compressed);
        const bytes = method === 0 ? Buffer.from(chunk) : inflateRawSync(chunk,{maxOutputLength: Math.max(1,plain)});
        if (bytes.length !== plain || crc32(bytes) !== crc) throw new Error('ZIP CRC/size mismatch');
        if (!dir) result.set(name,bytes);
        p += 46+nameLength+extra+comment;
    }
    ranges.sort((a,b)=>a[0]-b[0]);
    for (let i=1;i<ranges.length;i++) if (ranges[i]![0] < ranges[i-1]![1]) throw new Error('Overlapping ZIP entries');
    if (p!==end || !result.has('patch.json')) throw new Error('ZIP requires exactly one root patch.json');
    return result;
}
