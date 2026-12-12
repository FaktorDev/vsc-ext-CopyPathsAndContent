import { activateNative } from './ui/NativeExtension';
import * as vscode from "vscode";
import * as path from "path";

function toWorkspaceRelative(p: string): string {
  const wf = vscode.workspace.workspaceFolders?.[0];
  if (!wf) return p;
  const rel = path.relative(wf.uri.fsPath, p);
  return rel && !rel.startsWith("..") ? rel : p;
}

function formatOutput(items: { abs: string; display: string; text?: string; missing?: boolean }[]) {
  const t = "```";
  
  // 1. Спочатку перелік усіх файлів
  let out = items.map(x => x.display).join("\n") + "\n\n";
  
  // 2. Потім кожен файл: шлях, бектики, вміст, бектики
  for (const item of items) {
    out += item.display + "\n"; // Шлях ДО файлу (над кодом)
    out += t + "\n";            // Відкриваємо бектики
    
    // Вміст файлу або повідомлення про помилку
    out += item.missing ? "[ERROR: File not found/unavailable]" : (item.text ?? "");
    
    // Перевіряємо, щоб код закінчувався з нового рядка перед закриттям бектиків
    if (!out.endsWith("\n")) out += "\n";
    
    out += t + "\n\n";          // Закриваємо бектики і робимо відступ між файлами
  }
  
  return out.trimEnd(); // Прибираємо зайві порожні рядки в самому кінці
}

async function readText(uri: vscode.Uri): Promise<string> {
  const bytes = await vscode.workspace.fs.readFile(uri);
  return Buffer.from(bytes).toString("utf8");
}

export function activate(context: vscode.ExtensionContext) {
  const cmd = vscode.commands.registerCommand(
    "fgs.copyPathsAndContents",
    async (uri?: vscode.Uri, uris?: vscode.Uri[]) => {
      const picked = (uris && uris.length ? uris : uri ? [uri] : []).filter(u => u.scheme === "file");
      if (!picked.length) {
        vscode.window.showWarningMessage("Select one or more files in Explorer and call the command.");
        return;
      }

      const items: { abs: string; display: string; text?: string; missing?: boolean }[] = [];

      for (const u of picked) {
        try {
          const stat = await vscode.workspace.fs.stat(u);
          if (stat.type & vscode.FileType.Directory) continue;

          const abs = u.fsPath;
          const display = toWorkspaceRelative(abs);
          const text = await readText(u);

          items.push({ abs, display, text });
        } catch {
          const abs = u.fsPath;
          const display = toWorkspaceRelative(abs);
          items.push({ abs, display, missing: true });
        }
      }

      if (!items.length) {
        vscode.window.showWarningMessage("No files (possibly folders selected).");
        return;
      }

      const out = formatOutput(items);
      await vscode.env.clipboard.writeText(out);
      vscode.window.setStatusBarMessage(`Copied ${items.length} file(s)`, 2000);
    }
  );

  context.subscriptions.push(cmd);
  activateNative(context);
}
