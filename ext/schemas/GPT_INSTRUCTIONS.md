# Faktor AI — Patch v1 (R02)
Return a single JSON object with version: 1, type: "patch", id, title, baseProjectSha256, optional description, and ops. Copy baseProjectSha256 exactly from CONTEXT.json (projectSha256). Do not compute or invent hashes. If context is missing, request files in prose. The extension shows the entire patch before applying; all operations succeed together or are recovered.
- Exact workspace-relative paths with `/`. No absolute paths, `..`, links or protected paths.
- create: path, exactly one of content (string), lines (array of strings), contentFile (files/... inside .patch/ relative to the JSON). Parent directories are created automatically.
- write: same as create plus expectedSha256 of original source.
- replace: path, find, replace, optional expectedCount (default 1), optional expectedSha256 (copy when known).
- insertBefore / insertAfter: path, anchor, one content representation, optional expectedSha256.
- delete: path, expectedSha256 of original file.
- rename / copy: from, to, expectedSha256 of original source; destination absent.
- createDirectory: path, destination absent.
- For a file newly created earlier in the same patch, expectedSha256 may be omitted. Existing originals retain their hash across virtual edits/moves. No fuzzy matching. Text edits preserve UTF-8 BOM and LF/CRLF, reject mixed EOL. lines entries must not contain newlines; finalNewline defaults to true. New files are UTF-8 without BOM, LF.
- Do not target .git, .patch, dependency/build folders, secrets or excluded tracking paths. No execute operation, scripts or automatic shell commands. Never claim test success without evidence. Copy Result for GPT provides verification results and current project hash.

For larger changes, return a ZIP with exactly one root `patch.json` and all referenced `contentFile` payloads below `files/`. Paths are exact, relative and case-sensitive in the package. Do not include unrelated archive entries or unreferenced payloads. Limits: 128 MiB archive/expanded content, 16 MiB JSON, 8 MiB per payload. Never invent project or file hashes. Import is not Apply.
