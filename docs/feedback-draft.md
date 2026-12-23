# Tool feedback from Night Crew

## Tirion

We used Tirion to build Night Crew and to edit dependencies in isolated workspaces during a [6½-hour shift](shift.md). All nine runtime worker calls completed. Keeping GitHub credentials outside the editor let us verify each proposed diff before publication. Three changes passed and merged.

During development, some failed exits gave too little detail to tell a provider usage limit from an authentication error or a transient connection failure. We had to check the active profile and send a small probe before launch. A structured error category, retry time and non-secret profile identifier would help us pause safely and explain a failure without recording raw model output.

## Omega

The strongest moment was [killing the worker after the branch was published](../runs/trial-publish-drill/drill.jsonl). Omega resumed at verification. The crew found the branch on GitHub and finished with one PR and one merge. The at-least-once warning was valuable. It also meant we needed our own reconciliation for writes that might have succeeded just before the process died. A worked example of a lost response, with a durable operation ID and a lookup before retry, would help new teams.

During the [unattended shift](../runs/night-1798018200000/provider-usage.jsonl), two Gemini network failures were each followed by a successful Groq response. During prior trials we saw [calls near our 25-second timeout](../runs/trial-merge-dec23/trace.jsonl) and [HTTP 503](../runs/trial-merge-recovery/trace.jsonl). These provider errors do not establish quota exhaustion. A common checkpoint field for provider, elapsed time and fallback reason would make the next morning's investigation easier.
