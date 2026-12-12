import * as vscode from 'vscode';
import * as path from 'node:path';
export async function chooseRoot(uri?:vscode.Uri):Promise<vscode.WorkspaceFolder|undefined>{
    if(uri){const root=vscode.workspace.getWorkspaceFolder(uri);if(root?.uri.scheme==='file')return root;}
    const roots=(vscode.workspace.workspaceFolders??[]).filter(r=>r.uri.scheme==='file');
    if(roots.length===1)return roots[0];
    if(roots.length===0){void vscode.window.showWarningMessage('Open a local project first.');return undefined;}
    return vscode.window.showWorkspaceFolderPick({placeHolder:'Choose a project'}).then(r=>r?.uri.scheme==='file'?r:undefined);
}
export function relative(root:vscode.WorkspaceFolder,uri:vscode.Uri):string{
    const value=path.relative(root.uri.fsPath,uri.fsPath);
    if(value==='..'||value.startsWith('..'+path.sep)||path.isAbsolute(value))throw new Error('Selection is outside the project.');
    return value.split(path.sep).join('/')||'.';
}
export async function ensureSaved(root:vscode.WorkspaceFolder):Promise<boolean>{
    const dirty=vscode.workspace.textDocuments.filter(d=>d.isDirty&&d.uri.scheme==='file'&&vscode.workspace.getWorkspaceFolder(d.uri)?.uri.toString()===root.uri.toString());
    if(!dirty.length)return true;
    if(await vscode.window.showWarningMessage('Save project files before reading disk context or preview?',{modal:true},'Save')!=='Save')return false;
    for(const document of dirty)if(!await document.save())return false;
    return true;
}
