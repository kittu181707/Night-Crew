# Tool feedback from building Night Crew

## Tirion

The headless interface let the Fixer request a change in a temporary workspace without exposing a GitHub credential. The verifier could then check the exact diff independently. The most useful diagnostic would be a structured distinction between a provider usage limit, an authentication problem and a transient connection failure. A generic unsuccessful exit left us unable to tell when to wait. A reset time and a safe profile identifier in the result would help.

## Omega

Saving the workflow made it possible to interrupt verification and resume it. The at-least-once tool warning mattered because a crash can happen after GitHub accepts a write and before the local receipt records it. We had to compare the saved branch, PR and commit against GitHub before repeating a write. A worked example of recovering a lost response would help new users.

The [December 23 trace](../runs/trial-merge-dec23/trace.jsonl) includes Gemini calls that failed around our 25-second timeout. An [earlier run](../runs/trial-merge-recovery/trace.jsonl) captured an HTTP 503. Those are observations about the provider route. They don't establish that a quota was exhausted. A standard way to attach the provider, elapsed time and retry decision to the checkpoint would make these failures easier to explain.
