# R03 local acceptance and next work

## Build gate
- Run the executable R03 ZIP from the exact R02 source. The runner verifies source hashes, preserves unrelated files, backs up changes, runs npm ci/typecheck/test/package, and verifies the VSIX inventory. It never installs, commits, or modifies PATH. Optional npm audit evidence is non-blocking.
- Expected artifact: `artifacts/faktor-ai-r03.vsix`. Install explicitly and reload the window. Keep the R02 VSIX and source backup. No migration of R02 snapshot hashes is required; do not downgrade while an Edit Session is active.

## Disposable workspace acceptance (not yet executed in a real Extension Host)
1. Open a trusted test workspace; verify Patch Mode, two compact Collector fields, Collect button and toolbar command. Collect and inspect context manifest. Verify light/dark/high contrast icons at normal sidebar width.
2. Drag a JSON file from Windows Explorer into the Incoming Patches tree row; check automatic preview, original file untouched and no automatic apply. Test Browse and clipboard, duplicates, same patch ID with different content. Open native Diff and Apply. Verify checkpoint and actual bytes.
3. Drag a ZIP containing `patch.json` plus `files/foo.ts`, referenced by `contentFile`. Import two packages with the same payload path; confirm isolation. Test invalid ZIP/error presentation. Archive an incoming patch and verify history remains.
4. Start Edit Mode, create/modify/delete files and save. Close/reopen VS Code; verify active session and Local Changes. Import a patch while editing; Apply, direct Commit and Restore must be blocked. Commit & Finish; verify one manual checkpoint. Undo, Redo and Compare. Return to an earlier state, create an alternate branch and restore both.
5. Start Edit Mode and edit multiple files; Discard with explicit confirmation; compare exact bytes to session base. Test Cancel. Test manual drift before session start and preserve existing changes. Verify unsaved documents are never silently overwritten.
6. Run a configured direct executable verification (e.g. node.exe) with a passing and failing command. Check historical status and Copy Result for GPT. Build failure must not undo an applied patch.
7. Check reload of an existing R02 history and multi-root active workspace selection. Check a large real project for scan duration, UI lag and memory.

## Acceptance status
Linux core tests pass; full extension typecheck, Windows and VSIX packaging and the above real Extension Host tests are pending local execution. A successful package alone does not establish functional UI acceptance.

## Follow-up
- R03 acceptance: close any typecheck, Windows or extension-host findings; verify real drag/drop, mode controls, icon contrast and collector height. Keep previous source and checkpoint evidence. Run npm audit with actual dependency graph; distinguish dev tool vulnerabilities from runtime.
- R03 stabilization: measure scan cost; refine status and view-specific refresh, consider bounded scan concurrency and streaming ZIP import if necessary. Add integration test harness for real Extension Host. Verification process-tree cancellation and general Windows command adapters remain outstanding. Investigate safe retention of archived packages and orphaned snapshots without automatic deletion. Preserve user data and test R02 compatibility.
- R03 self-hosting: collect the extension repository, generate a real JSON/ZIP patch from that context, preview/apply, rebuild VSIX, reload and compare before/after snapshots. No Python delivery runner in normal product use.
- R04 Merge: three-way base/ours/theirs from stored snapshots, package identity and payload source; deterministic conflicts, native comparison and explicit resolution; transaction and two-parent checkpoint; test stale patches, manual edits and branches. Do not add force apply.
- R05: measured optimization, GC only with explicit policy, dependency scanner/context requests when justified. Planning/Handoff/MCP remain deferred.
