# Night Crew · Recording plan

Target length **2 minutes 48 seconds**. The [Night Shift rules](https://www.wemakedevs.org/hackathons/nightshift) cap the video at three minutes. Record genuine output. Keep the terminal legible and hide private paths, account details, prompts containing personal data and credentials.

## 0:00–0:14 · Start with a decision

Show [the report](shift.md) and the Rollup handover. Open the offline report from the extracted repo to use its filters.

> An unattended bot can leave you with a morning full of pull requests to inspect. Night Crew merged three changes on my fork, refused seven, and told me exactly which one to review first.

## 0:14–0:39 · Show Tirion building the project

Show the genuine Tirion build session for the development minimum checks and the corresponding [code change](https://github.com/kittu181707/Night-Crew/commit/ab01ff21c1533165fa1f6ffdbc0966df0c1e667c). Keep the session label and edit in frame. Show the [Night Crew gate](https://sonarcloud.io/summary/overall?id=kittu181707_Night-Crew) and the [Sonar fix with regression coverage](https://github.com/kittu181707/Night-Crew/commit/4351f64d0693943f0d3f792752326577abac6d56).

> Here’s Tirion building the checks that protect the lockfile. I used it as my main coding tool. SonarQube also caught issues in Night Crew itself. Here’s the fix and its regression test. The main branch passes the quality gate.

## 0:39–1:10 · Follow a real handoff

Show [lines 2–13](../runs/night-1798018200000.jsonl#L2-L13), [PR #5](https://github.com/kittu181707/night-crew-highlightjs/pull/5/files) and its [receipt](../runs/night-1798018200000/floor-45f056a11ac4f9c5-b7a93a58316c9dcb70511ad036681fe4785ce540.json). Zoom in on the test totals and the gate head beginning 85db6e47. Show the post-merge gate at 9658521f.

> Six agents run on Omega. Scout selected this Rollup plugin. Triage checked the policy. Fixer sent the edit to Tirion, and the crew synchronized the lockfile. The declared minimum now matches the tested version. No installed packages changed. Verifier ran the same 1,844 tests before and after. Three were skipped each time. Merger required SonarQube approval on this exact revision, then checked the squash. Reporter saved the evidence.

## 1:10–1:36 · Verify the full shift

Run `node scripts/check-shift.js night-1798018200000`. Show the [first](../runs/night-1798018200000.jsonl#L1) and [last](../runs/night-1798018200000.jsonl#L179) timestamps. Keep the elapsed time and monitoring interval visible together.

> We left the crew alone for six and a half hours. It handled ten items, then kept monitoring after the queue emptied. Two Gemini network calls failed. Groq picked up both decisions. This offline check compares the policy, log, receipts and gates. You can also check all three PRs on GitHub.

## 1:36–2:21 · Pull the plug on camera

Use the [Omega command](../README.md#pull-the-plug) in a fresh terminal after building. Keep the kill, confirmed exit and restart in the same shot. Point to the two different process IDs, the same item ID and the write counts. Show the second restart. Then cut to the [actual GitHub drill](../runs/trial-publish-drill/drill.jsonl#L3-L9) and [PR #3](https://github.com/kittu181707/night-crew-highlightjs/pull/3). The recorded shift and the two recovery tests are separate.

> Let’s crash a separate job at the worst moment, after the branch exists but before the PR is recorded. This is real Omega with local stand-ins for external services. Watch the process ID. The supervisor kills the worker. A different process opens the checkpoint and resumes verification on the same item. One fix, one branch, one PR, one merge. Restarting again changes nothing. We also tested that boundary on the live fork. Here’s the branch, the kill and the single resulting PR.

## 2:21–2:48 · Return to the maintainer

In the interactive Morning Report, select Refused and open Rollup. Return to the handover and end on the public repo URL.

> So what do I actually need to do this morning? Review Rollup. The proposed update changed 26 dependency requirements and exceeded our limits. Night Crew left it alone. I can inspect the receipt before deciding whether to take that risk. The other changes already have a test record, a quality gate and a link to the exact commit.
