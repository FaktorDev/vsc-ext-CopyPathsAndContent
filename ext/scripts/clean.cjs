const path=require('node:path');
const fs=require('node:fs');
const out=path.resolve(__dirname,'..','out');
fs.rmSync(out,{recursive:true,force:true});
