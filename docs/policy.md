# Policy and deterministic checks

Import these APIs using NodeNext `.js` paths.

- `parsePolicy(text): Policy` validates one UTF-8-sized YAML mapping (64 KiB maximum) and returns deeply frozen settings. Aliases, anchors, explicit tags, duplicate keys, directives, multiple documents and unknown settings are refused. Errors do not echo policy values.
- `loadPolicy(path): LockedPolicy` returns frozen `{ policy, hash, assertUnchanged() }`. The SHA-256 covers exact file bytes, not normalized YAML. Call `assertUnchanged()` before every stage and external write. Missing, replaced, edited, non-regular, symlinked or multiply linked policy files fail closed. The directory and ancestors must be trusted. This is a snapshot guard, not an OS sandbox or an atomic transaction with a later remote write.
- `triage(policy, item)` checks a stable-ID `WorkItem` discriminated by `class`. Eligibility at Level 0 is useful for a future dry run, but confers no write authority.
- `verifyChange(policy, item, changes, { action, usage })` checks explicit PR/merge authority, prior-action limits and deterministic diff constraints. `FileChange` has `path`, `before`, `after`. Represent renames as delete plus create. Results discriminate on `ok`, with existing run-log reason codes on failure and file/line totals on success.
- `authorizeAction`, `verifyIdentity`, `verifyTestCounts`, `verifyGate`, `verifyBase` are small pure checks for later orchestration. They check roles and distinct identities, original/new total/failed/skipped/assertion counts, an exact full head with an OK gate and zero new issues, and unchanged base/no existing work, respectively. Identity values and evidence must come from trusted orchestration, not the patch writer.

## Conservative scope

Only production `.js` in the Sonar item's allowlisted source directory/file is supported. Test, fixture, vendor, generated and declaration files are refused. Test changes are refused outright, including additions. embedded tests and reduced textual assertion counts also block a change. Textual checks are intentionally conservative, not a JavaScript parser or proof of unchanged behavior. Suppressions on added lines (including same-line edits) are refused. Paths are canonical portable relative paths. Traversal, Windows special names, case-folded duplicates and protected paths are refused. Diff limits count additions **plus** deletions, using `diffLines`.

Dependency changes require exactly existing root `package.json` and `package-lock.json` files. Only a single direct production, development or optional dependency may increase to a stable patch/minor in the same major. Exact, caret and tilde registry specs are supported. Aliases, URLs, prereleases and major/downgrade changes are refused. npm lockfiles v2/v3 must agree with the manifest and the requested installed versions. Only the target's version, canonical npm registry tarball URL and SHA-512 integrity metadata may change, including the v2 legacy map. Artifact integrity is checked for shape and consistency of the diff, **not** downloaded or authenticated here. Transitive churn is deliberately refused rather than guessed safe.

Minimal `target.repo` policies default to Level 0, disabled change classes, zero PR/merge budgets and non-weakening verifier guards. Write levels require explicit owner settings. Reserved classes remain disabled. The checked-in owner policy remains Level 0. only its stale implementation header changed.

## Boundary and verification

Tests under `test/policy-*.test.ts` cover real owner YAML, independent target names, parsing failures, tampering, path/suppression/test bypass attempts, trust limits, direct dependency scope and evidence helpers. They create temporary policy files, not run evidence. No adapters, agents, fresh-clone runner, receipt authorization or remote gate polling are implemented by this milestone. A deterministic pass alone never authorizes a merge.
