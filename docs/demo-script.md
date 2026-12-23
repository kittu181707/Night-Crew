# Night Crew demo script

**Unrecorded plan · 180 seconds · Record only after the real unattended run**

Follow one real overnight maintenance item from discovery to receipt. If it reaches a PR, show the real diff and revision-matched SonarQube PR analysis. Keep its item ID and relevant candidate SHA visible in the overnight scenes. A failed repair is a valid ending. Never invent success. The recovery scene uses a separate job and may use another item.

Bracketed fields below are production placeholders, never spoken copy. Fill them only from actual observations before recording. Spoken lines are in blockquotes. Adjust them to match the evidence, keeping the seven intervals unchanged. If a required view or result is missing, leave the recording blocked rather than substituting a mock.

### If the unattended run creates no PR

Keep the full six-hour log and one actual refusal on screen. Use the impact details to show exactly which file or dependency requirements would have changed. Say “The crew stopped before it opened a PR.” Only show these details when the receipt contains them. For a deferral or outage, show the recorded reason instead.

For the diff and gate segment, switch to a clearly labelled supervised trial, name its run ID and show its own receipt. Return to the unattended run for the timeline and totals. Explain how much time went to read-only monitoring. Leave any missing data marked unavailable.

## 0:00 to 0:20 · Can you trust this PR?

**Screen**

Open the real target fork and the source finding for the chosen maintenance item. Show its issue or dependency advisory and the affected file. Keep the item identifier visible, then show the tagline in the repository README.

Production fields — [target fork], [source finding], [item ID], [base SHA].

**Narration**

> I woke up to a pull request. Did the agent fix the problem, or just remove a failing test? I built Night Crew so I could check. Nothing merges without a receipt.

## 0:20 to 0:50 · Owner boundaries

**Screen**

Show the locked `nightcrew.yml` policy and its recorded hash beside the trust ladder. Highlight the chosen item's class, allowed scope and limits. Open a genuine Level 0 run on the target fork and its report. Show the finding that led to the chosen item and the evidence that this discovery run made no target changes. Do not create a policy or dry-run result for filming.

Production fields — [policy path and hash], [dry-run ID], [read-only evidence], [finding link].

**Narration**

> I start with a dry run. Here's what the crew found without changing the repository. At Level 1 it can open a pull request for me. At Level 2 it can merge, but only inside the limits I set here.

## 0:50 to 1:25 · Diff and gate

**Screen**

After the unattended run, record a view of Tirion's real stored development session history and matching git diff showing it building Night Crew, alongside that revision's checks. Label it as development history. Do not recreate the session or capture video before the run finishes. Then show Omega invoking Tirion for the selected target item, the resulting target diff and the target's fresh-clone build and test output. Open the SonarQube analysis tied to that exact target revision. Show the Night Crew project's own analysis and revision separately.

Use a red-to-green sequence only if both states genuinely occurred for this change and the analyses establish that sequence. Otherwise show the actual gate and diff without suggesting an initial failure. Keep both project names and revisions readable. No staged failure or recycled setup gate.

Production fields — [stored development session and matching diff], [Night Crew revision and check results], [Omega invocation], [target revision and check results], [both analysis links and actual gates].

**Narration**

> I used Tirion to build Night Crew. You can see the change it wrote here. Now watch it work on the fork. Omega hands it the issue, and a different agent checks the patch in a clean checkout. See this commit ID? It matches the one SonarQube analyzed.

## 1:25 to 1:55 · The overnight record

**Screen**

Open the original unattended Omega log. Show its start, end and measured duration of at least six real hours, then navigate timestamped activity across the window. Show named roles, policy hash and saved stages, including the chosen item's trail. Show idle waits honestly. Keep the original log available beside any navigation view. A six-hour timestamp gap alone is insufficient evidence of work or non-intervention.

Production fields — [unattended run ID], [start and end with timezone], [measured duration], [activity ranges], [item checkpoint], [non-intervention record].

**Narration**

> Here’s the full overnight log. These timestamps span at least six hours without my input. If I filter by this item, I can follow the handoff from Scout to Fixer to Verifier. Each checkpoint tells Omega where to pick up if the process stops.

Speak the non-intervention statement only when the real evidence supports it.

## 1:55 to 2:25 · A separate recovery job

**Screen**

Record a fresh isolated recovery job after the unattended run, clearly labelled with its own run ID and target. Choose an unmerged item suitable for this test, independently of the overnight run. Show the Verifier mid-item, the saved checkpoint and actual process termination. Closing a terminal counts only if it really stops the worker. Within this recovery clip, keep the same item ID and base SHA before and after restart and show the saved resume stage.

Compare actual branch, PR and merge records before and after restart. Show that completed steps were not repeated and no duplicate work was created. An interrupted step may retry, but any repeated external operation must be reconciled against the existing result. Do not reset production history or replay a merged PR. If this recovery item cannot be tested safely, choose another unmerged item for this clip.

Production fields — [separate recovery run ID], [isolated target], [same item ID], [recovery base SHA], [saved stage], [before and after operation records].

**Narration**

> Now I'll stop a separate job while the Verifier is running. Watch the item ID and the commit. After restart, watch where Omega resumes. I can compare the log and the actual repository state before and after the interruption.

Use that final sentence only if the comparison proves it. Otherwise disclose the failure and block any crash-safety claim.

## 2:25 to 2:50 · An honest report

**Screen**

Return to the unattended run's Morning Report. Show what went wrong first, including refusals, failures, reverts and recovery events. Then show merges, then items needing attention, preserving empty sections. Open the selected item’s receipt and its pre-merge verification bound to candidate SHA and policy hash, followed by any appended outcome. Follow its links to the original finding, diff, policy result, test output, exact SonarQube analysis, independent verdict and Omega log lines. Show its actual final disposition without implying it merged if it did not.

Production fields — [report], [receipt], [actual disposition], [reason code if present], [evidence links].

**Narration**

> I start my morning with what went wrong. Then I can review merges and decisions that need me. Remember the original test question? This receipt lets me open the diff and compare the test counts for myself.

## 2:50 to 3:00 · Measured change

**Screen**

Show the two real before/after comparisons, SonarQube open issues and outdated dependencies, on the same target fork with revisions, timestamps and consistent measurement definitions. Use only available comparable measurements. End on the documented Level 0 entry point only after it genuinely works. Otherwise identify it as unavailable and do not present a runnable command.

Production fields — [comparable baseline and final observations], [revisions], [verified Level 0 instructions or availability limitation].

**Narration**

> Compare the open issues and outdated packages. Try Level 0 on your own repository.

If comparable measurements or Level 0 are unavailable, say so plainly instead of using the corresponding sentence.

## Evidence checklist before recording

- [ ] One real overnight item is traceable through its recorded disposition. Any separate supervised PR evidence carries its own run ID and a visible label.
- [ ] Tirion's real stored development session, matching diff and Omega's real Tirion invocation are available. Video capture begins only after the unattended run.
- [ ] Both repositories have revision-matched check output and SonarQube analyses on real code.
- [ ] The unattended run has six or more real hours of timestamped activity and evidence of no human interaction.
- [ ] The separate interruption recording proves same-item resume, preserved completed steps and no duplicate branch, PR or merge.
- [ ] Report and receipt links open and agree with original evidence. Any missing measurement is disclosed.
- [ ] No staged gate transition, fabricated count, trimmed run log or setup-only recovery is presented as product evidence.
- [ ] Any revert-on-red evidence remains a third, separate labelled test. This cut reserves no time for it.

Nothing in this script is a recording or a completed capability claim. See [setup status](setup-status.md) and [smoke-test observations](smoke-test.md) for the current boundary.
