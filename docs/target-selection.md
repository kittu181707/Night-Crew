# Target selection

**21 December 2026** · [Maintenance fork](https://github.com/kittu181707/night-crew-highlightjs) · [Owner policy](../nightcrew.yml) · [Measured baseline](../runs/baseline.json)

We selected **Highlight.js**. Its 168 candidates clear the target of 40 and its full Node suite runs in seconds. The main tradeoff is timing sensitivity. The verifier must run tests without competing builds or scans and must block merging on a failed attempt. The policy starts at Level 0. Enforcement and the dry-run CLI are still to come.

## Comparison

| Candidate and pinned upstream revision | Branch | License | Recent commits | Source NCLOC | Local issues | Selected rule findings | Outdated direct deps | Eligible patch | Eligible minor | Candidate pool |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [Highlight.js · 4ed83420](https://github.com/highlightjs/highlight.js/tree/4ed8342069dee155ed066b29a761f03dba0977bb) | main | BSD-3-Clause | 110 | 68,112 | 172 | 159 in 77 files | 11 | 2 | 7 | 168 |
| [Ramda · 18b27a4e](https://github.com/ramda/ramda/tree/18b27a4e1a1fb22b1c243d73797e8e2cf5a7ddfa) | master | MIT | 7 | 4,801 | 302 | 1 | 22 | 3 | 13 | 17 |
| [Cheerio · 583f88b8](https://github.com/cheeriojs/cheerio/tree/583f88b8b1d03f2388140c8025317f9b5e2a1cfa) | main | MIT | 86 | 10,133 | 10 | 0 | 6 | 2 | 3 | 5 |

The pool adds findings to compatible upgrades. Findings can overlap in one file. Neither the number of safe merges nor the duration of a run can be predicted from this count. Ramda's 279 critical-severity findings are disallowed and do not contribute.

## How we compared the candidates

We ran read-only checks directly, before implementing the Level 0 CLI. Each project had its own shallow clone and Docker volume. We used Linux ARM64, Node 24.22.2 and npm 11.19.1 as a non-root user. We ran `npm ci --ignore-scripts --no-fund --no-audit` and `npm outdated --json --depth=0`, then disabled networking for `npm run build` and `npm test`. The outdated command returned exit code 1 with a list of packages. We counted stable patch and minor increases from `current` to `wanted` for direct dependencies, including development tools.

We scanned `src/` or, for Ramda, `source/` with SonarQube Community Build 26.12.0.136340, scanner 8.5.0.16571 and the default Sonar way core profile. Local issues and non-comment lines of code (NCLOC) cover these roots, including styles. Recent commits are reachable from each pinned revision since 21 November 2026 at 00:00 UTC.

We checked the same rule across projects. `javascript:S8786` flags potentially slow regular expressions. This is a prompt for review. A change can affect which language Highlight.js detects or how it marks up text, so the original detection and markup tests matter. We counted open MINOR and MAJOR code smells in production JavaScript, excluding tests, fixtures, vendor, generated and declaration files.

## Builds and full tests

### Highlight.js

The initial two-CPU run built in 6.79s. Tests exited 1 after 10.42s with 1,840 passing, 3 pending and 1 failing timing assertion at 1,009ms against 1,000ms. A repeat had another timing failure at 1,043ms against 1,000ms, followed by a passing repeat.

A fresh isolated four-CPU clone at the same SHA, with the scanner idle, built in 5.15s. Three full suites passed in 8.44s, 7.82s and 8.05s, each with 1,841 passing and 3 pending. No timeouts or tests were changed. Quiet sequential checks are required and a failed attempt blocks merge. Later passes do not erase the earlier failures.

### Ramda

Build passed in 5.86s. Full tests passed with 1,271 passing in 8.38s. Two further full passes took 7.74s and 6.09s. Its eligible pool was much smaller than Highlight.js despite the larger local issue total.

### Cheerio

Build passed in 28.74s. Root `npm test` stopped at ESLint because of missing Astro configuration after 29.07s. A separate website `npm ci --ignore-scripts` followed by a rerun still stopped at lint with 27 errors after 27.91s. No manual fixes were made. Upstream CI also restores `package.json` and builds the website, so these measurements do not establish that upstream is broken.

## History screening

Gitleaks 8.30.1 performed redacted scans of reachable default-branch history on separate full clones at the pinned upstream SHAs. Highlight.js and Ramda had no findings. Cheerio had 4 unverified website matches. No secret values are reproduced and these matches are not allegations of exposed secrets. Scans cannot prove absence.

## Fork and Cloud evidence

We forked only the default branch. All writes stayed in the owner's repositories. The first [Cloud analysis](https://sonarcloud.io/summary/overall?id=kittu181707_night-crew-highlightjs) on `4ed83420` returned `NONE` for the quality gate. The [fork notice](https://github.com/kittu181707/night-crew-highlightjs/commit/bf225cfc7947021900c3cc6b67af2bd0de716535) documented ownership and verification without changing library code or tests.

On `bf225cfc` the Cloud gate passed. Its whole-project scan found 202 open issues, including 161 for the selected rule. Two are outside `src/`, leaving 159 in 77 files. The [baseline](../runs/baseline.json) records the analysis ID, counts, exact upgrades and two clean clones at that revision.

| Clone | Build | Test 1 | Test 2 | Test 3 |
| --- | --- | --- | --- | --- |
| First | 4.51 s | Failed in 8.29 s | Passed in 7.05 s | Passed in 7.61 s |
| Second | 4.33 s | Passed in 7.19 s | Passed in 6.90 s | Passed in 8.13 s |

The first suite recorded 1,840 passes, 3 pending and a timing failure at 1,181 ms against a 1,000 ms budget. Each passing suite recorded 1,841 passes and 3 pending. The baseline preserves all six outcomes. No unattended maintenance has run and no upstream pull requests were opened.
