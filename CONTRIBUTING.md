# Contributing to OpenPack

Start with a [local ride](README.md#first-ride). For a bug report, include the browser and OS, route, ride mode, input device and the shortest steps that reproduce it. Use a built-in route or a synthetic recording. A GPX or FIT file can reveal a home address, timestamps and health data. Never attach private ride links, raw captures, cookies, account exports or `.env` files. For sensitive issues use [private reporting](SECURITY.md).

Keep a pull request focused on one change. Describe what a rider will notice, which checks you ran and which devices you tested. For UI changes include desktop and phone screenshots with personal information removed. Distinguish simulated Bluetooth checks from testing on real hardware.

## Checks

From the repository root after `bun install --frozen-lockfile`:

```sh
bun run typecheck
bun test src
bun run build:client
bun bin/blueprints.ts --check
(cd backend && go test -race ./...)
```

For a focused change, run the relevant files, e.g. `bun test src/shared/ridePhysics.test.ts`. A few terrain regressions require specific locally prepared worlds. Their `OPENPACK_CITY_ROUTE`, `OPENPACK_TOWN_ROUTE` and `OPENPACK_COASTAL_ROUTE` identifiers belong only in an ignored `.env.test`.

- **Catalog changes:** edit `src/shared/catalogRoutes.ts`, run `bun bin/blueprints.ts`, and include the generated maps and backend catalog.
- **Room physics or protocol:** keep the TypeScript and Go implementations in sync. Run `bun bin/room-trace.ts` to regenerate the comparison fixtures and run the Go tests.
- **Browser tests:** use Node 22 and run `node node_modules/playwright-core/cli.js install chromium webkit`. With both local servers running, use `bun run e2e --only=free-ride` or `bun run e2e` for all suites. Use a disposable development database, never the hosted game.

## Source distributions

`bun run source` copies the current working files selected by `bin/export-source.ts` to a new folder under `.release/`. It does not publish, include Git history, or require a clean checkout. Update the file list when adding runtime resources. Review the output, scan it with `gitleaks dir --redact <folder>`, and verify a frozen install and the checks above in a fresh copy before release. A scanner cannot verify consent or licences.

Contribute only work you have permission to distribute. Original code contributions use the [AGPL-3.0-only licence](LICENSE). Include the original source, licence, author and changes for third-party resources in [THIRD_PARTY.md](THIRD_PARTY.md).
