# Faktor AI — R03 — Drag & Drop, Edit Sessions & UX

One VS Code extension; no .NET SDK, CopyMaster process or external runtime dependencies. Existing `f.exe` installations are untouched. R01 C# code remains in the predecessor archive/Git history if committed.

## Build and install

Run `powershell -ExecutionPolicy Bypass -File scripts/build.ps1` from the repo. Install `artifacts/faktor-ai-r03.vsix` using Extensions > Install from VSIX. Keep the previous VSIX for rollback. The old extension identity and Copy Paths + Contents command remain unchanged.

## Development loop

1. Open a trusted local workspace and select Faktor AI in the Activity Bar.
2. Fill Include also and Exclude pattern (one pattern per line, semicolons also accepted), click Collect, reveal the resulting ZIP. `.fignore` is the default collector filter; explicit Include also can override it, Exclude pattern takes precedence. Tracking is independent: `.git`, `.patch`, dependency/build folders and selected key/secret extensions are always excluded. Review files before sharing; this is not a comprehensive secret scanner.
3. Upload the ZIP and task to GPT. Drop JSON or ZIP into Incoming Patches, click the Browse row, paste JSON from the clipboard, or save a loose JSON in `.patch/`. ZIP packages require one root `patch.json` and referenced payloads under `files/`. Each package is stored independently under `.patch/inbox/<sha256>/`. Import never applies changes. Expand the patch and click a change to open a native diff. Apply uses the confirmed plan and exact project hash. R01 JSON without a base hash is preview-only. Apply again after preview if prompted.
4. Select Edit Mode to start a persistent editing session. Work normally in VS Code; Local Changes shows saved disk changes. Commit & Finish creates a local manual checkpoint, not a Git commit. Discard restores the session base after confirmation. Apply/Restore/direct commit are blocked by the core while editing. Finish or discard before Undo/Redo/Restore. If changes already exist before starting, save them as a separate checkpoint or cancel. Restart preserves the active session. Alternative branches remain.
5. Configure `faktorAi.verificationProfiles` (id, title, executable, args, cwd, timeoutSeconds) in VS Code settings and explicitly run verification. Copy Result for GPT includes current hash, matching verification reports and diagnostics.

## Boundaries

History stores exact tracked bytes and directory paths, not external state or Git index. Links/junctions are excluded; only ordinary local files are supported. Full project scans favor correctness over speed. Preview writes only internal storage. Collector ZIP is ZIP32 store-only; patch import supports bounded ZIP32 Store/Deflate with UTF-8 names and CRC checks. ZIP64, multi-disk, encryption and unsupported entry types are rejected. Max archive/expanded bytes 128 MiB, max JSON 16 MiB, max individual payload 8 MiB. Binary files are tracked but excluded from text context. Type-changing file/directory restoration and case-only rename are not supported. `.patch` is local and should be ignored in Git. Do not delete history while using checkpoints.

Transactions use durable journal + content-addressed snapshots and atomic individual-file writes. They do not provide global filesystem isolation; avoid concurrent external formatters/Git operations. Recovery stops on unknown external changes. Use Recover from History after interrupted operations; a dead owner lock can be cleared only on the same host after PID check. A lock without owner metadata requires manual inspection after closing all project windows. Recovery is not a substitute for external backup. Build/test verification is separate from Apply; failures do not automatically undo source changes.

Deferred: Merge, automatic context requests, RAR, dependency scanning, retention/GC, broader security policy and Handoff. The verification runner still requires direct executables on Windows (for npm use node.exe with the npm-cli.js path); process-tree timeout handling is not yet comprehensive. Read-only UI scan caching is event-driven, never authoritative for Apply. Archive incoming patches instead of deleting them; archive storage and history are retained. Use the Select Active Workspace command in multi-root windows. A native tree row is the drop target; VS Code controls its height and toolbar presentation.

## Manual acceptance

See R03_ACCEPTANCE.md at the repository root. A real VS Code host test, Windows Explorer drag/drop and visual theme checks are required before release.
