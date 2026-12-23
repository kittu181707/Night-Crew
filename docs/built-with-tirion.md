# Built with Tirion

The first audit covers [release a1d582f](https://github.com/kittu181707/Night-Crew/tree/a1d582f). It covers the build through the supervised Level 2 merge. Runtime edits in throwaway worker profiles are outside this count.

## Morning handover follow-up

Three additional ChatGPT-backed Tirion sessions wrote the [handover change](https://github.com/kittu181707/Night-Crew/commit/0a3ba819b268c73b6bdf6b7a738b57648ee126d4). The five source and test files were copied from Tirion's isolated checkout and compared byte for byte. Codex reviewed the change, requested fixes and ran checks. This brings the total to **51 recorded sessions**, including 25 with successful project-related writes, 18 text drafts, six without a confirmed edit or completed code draft and two setup probes.

| UTC on Dec 23 | Session prefix | Successful writes | Work |
| --- | --- | ---: | --- |
| 01:19 | e6311097 | 6 | Added the handover, connected report generation and rendering, and wrote tests in test/handover.test.ts and test/report.test.ts. |
| 01:24 | 5a071ab3 | 5 | Refined priority, stale-sample detection, receipt grouping and presentation in src/report/handover.ts and its tests. |
| 01:28 | aa0de9a1 | 1 | Fixed a quote escape in the test and added explicit sort comparators to the handover and its tests. |

## December 23 review and recovery work

Tirion's local session list recorded the following 17 completed build and review sessions after the handover work. The identifiers are session prefixes. They describe the work across iterations, including drafts that subsequent sessions corrected. Runtime calls on the fork are separate. Codex set up isolated checkouts, reviewed and combined the changes, ran tests, selected trial configuration and wrote documentation.

| Session prefixes | Changes |
| --- | --- |
| 6bc401ac, 46e1bd8e | Added opt-in lockfile limits and checked matching installations in both representations of npm v2 locks. |
| b307efa1, 50a02191 | Added the external process-kill driver, pinned inputs, write evidence and recovery checks. |
| 291a931b, fc8dea10 | Implemented Sonar finding identity checks, the review-only ceiling and structured deferrals. Restored publication before fresh-clone testing and moved revision requests ahead of publication. |
| 9a1d26ce | Converted merge and crash tests to dependency changes and updated Sonar fixtures. |
| 28165398, 19cb6a1b | Separated preflight counts, added the primary probe and connected end-of-shift reporting. |
| 0edd5e6a | Added per-attempt profile verification and sanitized provider usage logging. |
| cdb87c19, d59c4620, ce080264 | Added shift notes, notification support and original finding status, then restored retry diagnostics. |
| b9b7f5b6, 9cdd00b8, 17e5e282 | Passed live previews to Scout and fixed Windows child exit handling and imports. |
| b9e796dc | Corrected strict TypeScript checks in the Scout and notification tests. |

Four more Tirion sessions followed the live trials. Sessions `59abcecf` and `a2271afb` restored missing boundary line breaks in source proposals and replaced regex scanning with a linear walk. Sessions `213627e8` and `d384b0a2` distinguished unresolved finding evidence from a failing gate and added regression tests. This brings the documented build and review history to 72 sessions, including the earlier setup probes.

## What the history establishes

Tirion was the main coding workspace for building the policy, workflow, verification and recovery components. Codex coordinated the sessions, implemented some adapters and workflow integration, revised generated code, ran checks and prepared the evidence. The repository has no reliable line-by-line authorship split. Of 33 commits at this revision, 27 credit both tools and six have neither trailer. Those trailers describe assistance, not individual edits.

The default Tirion home and the separate Groq home contain **48 sessions** under this project directory through that revision. Two are hello.js setup probes. Of the remaining 46, **22 sessions** made 112 successful file-tool calls, **18 sessions** returned Groq-backed text drafts without a file write, and **six sessions** have no confirmed file change or completed code draft. The 22 include documentation, a selection utility and fork work. A single tool call can edit multiple paths. Two failed sessions made successful edits before stopping. One Ollama record still showed running at inspection, with no confirmed write.

For a concrete example, compare the [16 lines of existing-PR validation](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/crew/steps.ts#L108-L123) with session e96263c7. The [supervised trace](../runs/trial-promote-dec23/trace.jsonl) separately records the live Tirion invocation and the matching GitHub squash. Build history and runtime execution answer different questions.

## Complete file matches

These nine complete file outputs match Git blobs in the indicated commits. The check compared successful write_file content, complete apply_patch file contents and completed Groq drafts against historical Git blobs after converting CRLF to LF. It excluded outputs under 80 bytes and commits predating the session. A match establishes identical content, not exclusive authorship.

| Session prefix | File at commit | Git blob |
| --- | --- | --- |
| 03d644c9 | [package.json](https://github.com/kittu181707/Night-Crew/blob/502bea5/package.json) · 502bea5 | `e7fd399887c5880796de8f79a69fde358e77771c` |
| 03d644c9 | [tsconfig.json](https://github.com/kittu181707/Night-Crew/blob/502bea5/tsconfig.json) · 502bea5 | `8f0515a92c4bdbedc20e0ee8442c5655b7cdaac9` |
| 03d644c9 | [eslint.config.js](https://github.com/kittu181707/Night-Crew/blob/502bea5/eslint.config.js) · 502bea5 | `8ce02fd722c73c6e46f6d14743de7db74333b398` |
| 03d644c9 | [.github/workflows/ci.yml](https://github.com/kittu181707/Night-Crew/blob/502bea5/.github/workflows/ci.yml) · 502bea5 | `f688f96d72491167b1e4cc67e157ef637399b4d9` |
| 4a1cf067 | [test/policy-fixtures.ts](https://github.com/kittu181707/Night-Crew/blob/7308f12/test/policy-fixtures.ts) · 7308f12 | `a1f93d282d564608f24be9e0168a308281eb266d` |
| 4a1cf067 | [test/policy-loader.test.ts](https://github.com/kittu181707/Night-Crew/blob/7308f12/test/policy-loader.test.ts) · 7308f12 | `a2d9e99bf7b4419df1f66a93cd80a41478391e9e` |
| 4a1cf067 | [test/policy-edge-cases.test.ts](https://github.com/kittu181707/Night-Crew/blob/7308f12/test/policy-edge-cases.test.ts) · 7308f12 | `d8675adccb78f42f384011ba13c3164491a9f936` |
| 9ad87b5f | [src/adapters/audit.ts](https://github.com/kittu181707/Night-Crew/blob/fc7c637/src/adapters/audit.ts) · fc7c637 | `94802a36851952f17f53afb81c284d3331e30ead` |
| 423a84bd | [test/kill-worker.ts](https://github.com/kittu181707/Night-Crew/blob/994c6d9/test/kill-worker.ts) · 994c6d9 | `eb035fb6edcf7687683e8c2f5b342b8fc1637fce` |

## Session index

The table uses Tirion sessions list with all workspaces, archived sessions included and a working-directory filter for this project, once per profile. The audit joined each session with its own events.jsonl and counted only successful write_file and apply_patch completions. It uses UTC start times, shortened session IDs, and the recorded initial provider. File lists describe workspace edits. A draft may have been revised or discarded.

For 24 sessions the last column links to a matching passage in a1d582f. The comparison used complete writes, added or replaced line blocks from successful patches and completed Groq responses. It looked for consecutive unchanged lines in tracked TypeScript or JavaScript under src, test and scripts, with a minimum of eight lines and 160 characters, preferring production source. Passages can overlap or include pre-existing content. A blank means no passage selected. Raw prompts, local directories, credentials and private transcripts stay off GitHub.

| UTC in December 2026 | Session prefix | Provider | State | Writes | Paths or draft topic | Example match |
| --- | --- | --- | --- | ---: | --- | --- |
| 21 04:26 | f6514439 | chatgpt | completed | 1 | Setup probe · hello.js |  |
| 21 04:32 | c355dbfb | chatgpt | completed | 1 | Setup probe · hello.js |  |
| 21 04:41 | f3effbf3 | chatgpt | completed | 3 | `CONTRIBUTING.md`, `LICENSE`, `README.md`, `docs/demo-script.md`, `runs/.gitkeep`, `scripts/.gitkeep`, `src/adapters/.gitkeep`, `src/cli/.gitkeep`, `src/crew/.gitkeep`, `src/policy/.gitkeep`, `src/receipts/.gitkeep`, `src/report/.gitkeep`, `src/state/.gitkeep`, `test/.gitkeep` |  |
| 21 04:43 | ca6059cd | chatgpt | completed | 5 | `CONTRIBUTING.md`, `README.md`, `docs/demo-script.md` |  |
| 21 04:55 | 03d644c9 | chatgpt | completed | 9 | `.github/workflows/ci.yml`, `.gitignore`, `CONTRIBUTING.md`, `README.md`, `docs/setup-status.md`, `eslint.config.js`, `package.json`, `scripts/clean-dist.js`, `src/state/run-log.ts`, `test/run-log-validation.test.ts`, `test/run-log.test.ts`, `tsconfig.json` | [24 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/state/run-log.ts#L30-L53) |
| 21 05:00 | be60ed5c | chatgpt | completed | 3 | `.gitattributes`, `CONTRIBUTING.md`, `README.md`, `docs/setup-status.md`, `src/state/run-log.ts`, `test/run-log-validation.test.ts`, `test/run-log.test.ts` | [17 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/test/run-log-validation.test.ts#L40-L56) |
| 21 05:17 | 7d223aad | chatgpt | completed | 2 | `selection-summary.cjs` |  |
| 21 07:27 | 837afb76 | chatgpt | completed | 1 | `NIGHT-CREW.md` |  |
| 21 07:28 | 0408511d | chatgpt | completed | 2 | `README.md`, `docs/setup-status.md`, `docs/target-selection.md`, `nightcrew.yml` |  |
| 21 07:54 | 4a1cf067 | chatgpt | failed | 20 | `README.md`, `docs/policy.md`, `nightcrew.yml`, `src/policy/check.ts`, `src/policy/dependencies.ts`, `src/policy/loader.ts`, `src/policy/paths.ts`, `test/policy-check.test.ts`, `test/policy-dependencies.test.ts`, `test/policy-edge-cases.test.ts`, `test/policy-fixtures.ts`, `test/policy-loader.test.ts` | [100 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/policy/loader.ts#L21-L120) |
| 21 08:24 | 2815fe64 | chatgpt | failed | 0 | No confirmed edit · Adapter implementation request |  |
| 21 08:26 | 65fc7f18 | ollama | failed | 0 | No confirmed edit · npm audit parser request |  |
| 21 08:27 | 167cc8e8 | ollama | completed | 0 | No confirmed edit · npm audit parser request |  |
| 21 08:28 | 02fff9c5 | ollama | running | 0 | No confirmed edit · npm audit parser request |  |
| 21 08:32 | d5c39760 | groq | failed | 0 | No confirmed edit · Omega workflow request |  |
| 21 08:33 | 371e7bb3 | groq | failed | 0 | No confirmed edit · Omega workflow request |  |
| 21 08:33 | 93d37e97 | groq | completed | 0 | Draft · Omega orchestration |  |
| 21 08:33 | 9ad87b5f | groq | completed | 0 | Draft · npm outdated parser | [39 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/adapters/audit.ts#L10-L48) |
| 21 08:34 | 3924086c | groq | completed | 0 | Draft · Omega orchestration | [10 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/crew/omega.ts#L152-L161) |
| 21 08:37 | b3dbb227 | groq | completed | 0 | Draft · Checkpoint journal | [21 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/state/journal.ts#L85-L105) |
| 21 08:39 | 6a316a97 | groq | completed | 0 | Draft · Omega workflow tests |  |
| 21 08:44 | 98c79381 | groq | completed | 0 | Draft · Merge logic |  |
| 21 08:52 | 382a7614 | groq | completed | 0 | Draft · Report summary | [29 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/report/summary.ts#L45-L73) |
| 21 09:10 | dd6fc3bb | groq | completed | 0 | Draft · Model routing | [14 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/crew/models.ts#L39-L52) |
| 21 09:10 | 4758d397 | groq | completed | 0 | Draft · Test result parsing |  |
| 21 09:11 | fdba8f30 | groq | completed | 0 | Draft · SonarQube branch revision checks |  |
| 21 09:11 | 7b6867c6 | groq | completed | 0 | Draft · Omega orchestration | [32 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/crew/omega.ts#L131-L162) |
| 21 09:12 | ce451cef | groq | completed | 0 | Draft · Project configuration detection |  |
| 21 09:12 | 642000bb | groq | completed | 0 | Draft · Agent decision logic |  |
| 21 09:13 | 4df13574 | groq | completed | 0 | Draft · Agent decision logic | [10 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/crew/decisions.ts#L133-L142) |
| 21 09:14 | 9be43ed2 | groq | completed | 0 | Draft · Project configuration tests | [23 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/test/project.test.ts#L49-L71) |
| 21 09:16 | ccf6e0f9 | groq | completed | 0 | Draft · Crew workflow tests |  |
| 21 09:20 | 0bd92413 | groq | completed | 0 | Draft · Crew integration tests |  |
| 21 09:27 | cb68862c | chatgpt | completed | 5 | `src/cli/review.ts`, `test/review.test.ts` | [35 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/cli/review.ts#L28-L62) |
| 21 09:29 | 8d891b5f | groq | completed | 0 | Draft · Overnight scheduler |  |
| 21 09:31 | 423a84bd | chatgpt | completed | 4 | `test/kill-worker.ts`, `test/kill.test.ts` | [104 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/test/kill.test.ts#L41-L144) |
| 21 09:33 | cdc3a45c | chatgpt | completed | 4 | `src/adapters/public-git.ts`, `test/public-git.test.ts` | [49 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/adapters/public-git.ts#L19-L67) |
| 21 09:35 | 5e7dce45 | chatgpt | completed | 7 | `src/crew/contracts.ts`, `src/crew/run.ts`, `test/overnight.test.ts` | [13 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/crew/run.ts#L277-L289) |
| 21 09:36 | a0b1a855 | chatgpt | completed | 5 | `src/adapters/gh.ts`, `test/gh.test.ts` | [51 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/adapters/gh.ts#L78-L128) |
| 21 13:02 | f721516f | chatgpt | failed | 1 | `src/adapters/process.ts`, `src/adapters/results.ts`, `src/adapters/sandbox.ts` |  |
| 21 13:08 | b81d6f27 | chatgpt | completed | 6 | `src/adapters/results.ts`, `src/crew/contracts.ts`, `src/crew/run.ts`, `src/crew/steps.ts`, `src/receipts/view.ts`, `src/report/render.ts`, `test/flaky-retry.test.ts`, `test/test-diagnostics.test.ts` | [31 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/crew/steps.ts#L170-L200) |
| 21 13:15 | 11fde23d | chatgpt | completed | 5 | `src/crew/contracts.ts`, `src/crew/run.ts`, `src/crew/steps.ts`, `src/policy/loader.ts`, `test/overnight.test.ts`, `test/pacing.test.ts`, `test/policy-loader.test.ts`, `test/schedule.test.ts` | [51 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/test/pacing.test.ts#L1-L51) |
| 22 17:23 | 8fcd36ed | chatgpt | completed | 5 | `src/adapters/tirion.ts`, `test/worker-reliability.test.ts` | [22 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/adapters/tirion.ts#L49-L70) |
| 22 17:36 | b1111827 | chatgpt | completed | 1 | `scripts/supervised.js` | [33 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/scripts/supervised.js#L60-L92) |
| 22 17:44 | 260fcb90 | chatgpt | completed | 6 | `scripts/supervised.js`, `src/crew/contracts.ts`, `src/crew/run.ts`, `test/refusal-recovery.test.ts` | [12 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/crew/run.ts#L203-L214) |
| 23 00:41 | f1bb9273 | chatgpt | completed | 8 | `src/crew/contracts.ts`, `src/crew/decisions.ts`, `src/crew/impact.ts`, `src/crew/steps.ts`, `src/receipts/view.ts`, `test/impact.test.ts` | [47 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/crew/impact.ts#L139-L185) |
| 23 00:47 | c6791f2e | chatgpt | completed | 3 | `src/adapters/gh.ts`, `src/adapters/github.ts`, `src/crew/contracts.ts`, `src/crew/steps.ts`, `test/adapters-http.test.ts`, `test/crew.test.ts`, `test/gh.test.ts` | [13 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/adapters/github.ts#L96-L108) |
| 23 00:47 | e96263c7 | chatgpt | completed | 7 | `src/crew/contracts.ts`, `src/crew/run.ts`, `src/crew/steps.ts`, `test/promotion.test.ts` | [16 lines](https://github.com/kittu181707/Night-Crew/blob/a1d582f/src/crew/steps.ts#L108-L123) |

## December 23 afternoon release

Tirion's session list showed nine completed sessions across the five checkouts for [development minimums](https://github.com/kittu181707/Night-Crew/commit/ab01ff21c1533165fa1f6ffdbc0966df0c1e667c) and the follow-up Sonar cleanup. The groups below identify the scope of each checkout. Session counts include revisions of earlier edits.

| Session prefixes | Work |
| --- | --- |
| 045072cf, e99a9f5a, 0f150dae | Policy loader, allowed range changes, unchanged installation checks and policy tests |
| a84e0a8d, 56a2b9c0 | Scout inventory, preflight, Tirion prompt, publication reservations and Level 2 checks |
| 2483fd4d, 3b7a0bc1 | Receipts, report language and rendering tests |
| 608f544c | Workflow regression tests |
| 992d25d9 | Cleared S7737 in the preview helper |

Codex combined the test edits, applied the owner's limits and schedule, ran checks, documented the results and published the release.

### Independent local SonarQube replay

The Tirion session list also shows four completed sessions in the replay checkout. Sessions c5ebf6dd and 5587c658 developed the local scanner, evidence checks and tests. Session 747c4476 corrected profile assignment and scan inputs. Session 5800e783 handled missing analyzer metadata and separated failure stages. Codex ran the Docker scans and checked the receipts.

Session 7eb9e3a8 pinned the Docker executable and restricted the API endpoint to the validated loopback port after Cloud flagged S4036 and S5332.

## After the unattended shift

The [evidence commit](https://github.com/kittu181707/Night-Crew/commit/4af65b9) contains the shift produced by version 19ba30c. These follow-up sessions added ways to inspect and reproduce results. They did not run the shift or change its decisions.

| Tirion session prefix | Contribution |
| --- | --- |
| 09523c85 | Wrote the [offline consistency check](../scripts/check-shift.js) and [tests](../test/check-shift.test.js) using the saved evidence. |
| c475623c | Added duration formatting, assertion count checks and tests for refused items carrying PRs. |
| 0e1b5a07 | Added optional process and write-count diagnostics to the [Omega recovery test](../test/kill.test.ts). |
| ddeadf2e | Included the two evidence test suites in the CI check command. |

Codex checked the generated changes, ran the tests, compared receipts with GitHub, wrote documentation and prepared the handover.

Session 2c100679 addressed [S8707 on log selection](https://sonarcloud.io/project/issues?id=kittu181707_Night-Crew&open=AaKjxPGwirBHIlrcF9r4), [S8707 on the report directory](https://sonarcloud.io/project/issues?id=kittu181707_Night-Crew&open=AaKjxPGwirBHIlrcF9r5) and [S6845 on the observation table](https://sonarcloud.io/project/issues?id=kittu181707_Night-Crew&open=AaKjwU-oR6xQaeylsV8n). Tirion switched to selecting regular files and directories from a local listing, updated the table to use page scrolling and added regression tests. The generated report received the same presentation change. The recorded events and JSON receipts remain unchanged.
