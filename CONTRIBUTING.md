# Contributing

Use Node.js 22.18 or later. Run `npm ci --ignore-scripts` and `npm run check`. CI checks Node 22 and 24.

- Add regression tests under `test/`. Keep fixtures separate from recorded runs.
- Keep credentials in a local `.env`. Never commit the SQLite journal or provider tokens.
- Changes to a write path should cover refusal, interrupted execution and retries.
- Review [agent roles](docs/crew.md), [service boundaries](docs/adapters.md) and [policy checks](docs/policy.md) before changing merge behavior.

Use a fork you control for live tests. The default policy is read-only.
