/* VS Code webview bridge. No external resources. */
const vscode = acquireVsCodeApi();
const $ = id => document.getElementById(id);
const include = $('include'), exclude = $('exclude'), title = $('commitTitle');
let busy=false, editing=false, recovery=false;
function render() {
    $('patchPanel').hidden=editing;
    $('editPanel').hidden=!editing;
    $('patchMode').setAttribute('aria-pressed',String(!editing));
    $('editMode').setAttribute('aria-pressed',String(editing));
    $('editMode').disabled=busy||editing||recovery;
    $('patchMode').disabled=busy||!editing||recovery;
    $('collect').disabled=busy||editing||recovery;
    $('finish').disabled=busy||!editing||recovery||!title.value.trim();
    $('discard').disabled=busy||!editing||recovery;
}
function send(type, extra={}) { vscode.postMessage({type,includeAlso:include.value,excludePattern:exclude.value,...extra}); }
function act(type,extra={}){busy=true;render();send(type,extra);}
include.addEventListener('change',()=>send('settings'));
exclude.addEventListener('change',()=>send('settings'));
title.addEventListener('input',render);
$('collect').addEventListener('click',()=>act('collect'));
$('editMode').addEventListener('click',()=>act('startEdit'));
$('patchMode').addEventListener('click',()=>act('finishEdit',{title:title.value}));
$('finish').addEventListener('click',()=>act('finishEdit',{title:title.value}));
$('discard').addEventListener('click',()=>act('discardEdit'));
window.addEventListener('message',({data})=>{
    if(data.type==='settings'){include.value=data.includeAlso;exclude.value=data.excludePattern;}
    if(data.type==='mode'){
        if(editing&&!data.editing)title.value='';
        editing=data.editing;busy=data.busy;recovery=data.recovery;
        $('status').textContent=data.recovery?'Recovery required — use History > Recover':`${data.root}${data.checkpoint?' · '+data.checkpoint:''}${busy?' · Working…':''}`;
    }
    if(data.type==='error'){$('status').textContent=data.message;busy=false;recovery=true;}
    render();
});
render();vscode.postMessage({type:'ready'});
