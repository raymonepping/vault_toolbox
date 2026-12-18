# STATE: vault_toolbox build log

## Task 1: skeleton, report contract, project docs

- `src/contract.ts`: `Severity`, `Evidence`, `Finding`, `Report`, `SEVERITY_ORDER`, `makeReport` (sorts by subject then id, version from `package.json`), `exitCode`.
- `test/contract.test.ts`: exit codes, sorting and header, byte-stable output, no input mutation.
- `package.json`, `tsconfig.json`, `Makefile`, `.gitignore`, README, `.claude/CLAUDE.md`.
- Dev dependencies: `typescript` and `@types/node`. `@types/node` is the second one, allowed by ruling: `tsc` needs it for `node:fs`, `node:test` types (`types: ["node"]`).
- `node --test test/` discovers `*.test.ts` on Node 26.14, so no explicit glob is needed.

## Task 2: config and Vault client

- `src/config.ts`: `loadConfig` takes address (flag, `VTBX_ADDRS`, `VAULT_ADDR`), CA, token (file preferred), namespace, timeout; `UsageError` for `VAULT_SKIP_VERIFY`, https without CA, non-loopback http, bad token, unreadable CA.
- `src/vault/client.ts`: `VaultClient.get` over `node:https` or `node:http`, timeout by `setTimeout` + `AbortController`, up to 2 retries on network errors, 429 and 5xx other than 501/503, no redirects (307 returned with its Location), `VaultUnreachable` carries only the reason.

## Task 3: doctor and the human renderer

- `src/instruments/doctor.ts`: per node health mode (from the body, status as fallback), seal status, version and edition, clock skew; per cluster group the authenticated checks; `src/render/human.ts` prints one line per finding.
- A failing check adds one `fail` and keeps the data of earlier checks; an unreachable node stays in `data.nodes`.

## Task 4: activity normalization, filters, `consumption count`

- `src/activity/normalize.ts` reads the old and the new activity schema into one `ActivityDoc`; `src/activity/filter.ts` loads exclude and non-production regex lists.
- `countClients` returns namespaces, mounts, reconciliation, months, totals and optional entitlement against the reported total.

## Task 5: `consumption diff` and `consumption namespaces`

- `diffClients`: per namespace old/new/delta, summary, top up and down, non-production movers.
- `namespacePrefixes`: client share per prefix and suggested exclude patterns below a threshold.

## Task 6: Markdown, CSV, atomic writes, consumption CLI

- `src/render/markdown.ts`, `src/render/csv.ts` (`en` comma, `eu` semicolon and decimal comma), `src/io/write.ts` (temp files, renames after all writes).
- `src/app/run.ts` is the service layer (typed options in, rendered files out); `src/cli.ts` parses argv, prints and writes.

## Task 7: clients instrument

- `src/instruments/clients.ts` reads `sys/internal/counters/config` and `sys/internal/counters/activity` for a window and runs the same counting as `consumption count`; it also returns the activity export.
- Default window is the last 12 full UTC months.

## Task 8a: reader policy, live harness, docs

Status: v0 built; live proof done (8b, below).

- `policy/vault-toolbox-reader.hcl`: six `read` paths, nothing else.
- `.env.example`: `VTBX_ADDRS`, `VAULT_CACERT`, `VAULT_TOKEN_FILE`.
- `make live` runs `scripts/live.sh`; `scripts/same-data.ts` exports `diffData` (ignores `data.nodes[].skew_s` and `data.checks[].token.ttl_s`), tested in `test/same-data.test.ts`.
- `README.md`, `docs/usage.md`, `CHANGELOG.md` 0.1.0.
- Token hand-off, live run and recorded output: see Task 8b.

## Task 8b: live proof against key_rotation (2026-12-18)

Setup: key_rotation up (`make up` there), policy written and a 24 h reader token minted on vault-1 by the user into `.secrets/reader-token`. `make live` reads `.env.example` only.

Final run (`make live`, exit 0; every step exit 0; `doctor data stable`):

| Node | Mode | Version | Seal | Other |
|---|---|---|---|---|
| vault-1 `https://localhost:18701` | active | 2.0.4 Enterprise | transit | licence 3299 days, 2 auth methods, 6 secret mounts, token ok |
| vault-s `https://localhost:18700` | active | 2.0.4 | shamir 1/1 | separate cluster (unauthenticated checks only) |

- Doctor: 12 ok, 6 info, 0 warn, 0 fail. Clock skew 0 to 1 s on both nodes.
- Clients, default window 2025-12-01 to 2026-11-30: activity log on (retention 48 months), "no activity in this window" (the lab's activity is all in the current month, which the default excludes).
- Clients, `--start 2026-12-01T00:00:00Z --end 2026-12-18T23:59:59Z`: 1 non-entity client on `auth/token/` in `root`, most likely the reader token itself.

Fixed after the first live run, each test-first:

- Totals showed only in JSON and Markdown: `countClients` now always emits the info finding `consumption.total`, except on the clients no-activity and error paths.
- The token TTL warning fired on the recommended 24 h token: it now warns below 1 hour.
- `docs/usage.md` now says the default window excludes the current month and the reader token counts as a client.

## Final review fixes (2026-12-18)

- TLS: requests pass `rejectUnauthorized: true`, so `NODE_TLS_REJECT_UNAUTHORIZED=0` no longer weakens verification.
- Parse errors for `--file` and `--filter` name the file and say "not valid JSON"; they never quote content.
- `--start` and `--end`: `YYYY-MM-DD` as UTC, or ISO with `Z` or an offset; a time without a zone is refused.
- Contract: `kind` on every report; ids `<instrument>.<check>`; subjects are a node, `cluster:<name>` or `report`. `clients.md` renders the same tables as `consumption count`.
- Doctor runs token, licence, mounts and auths once per cluster (active node), in any address order; duplicate addresses are dropped; results are in `data.checks`.
- `--out` removes stale CSV and Markdown of the same base; a directory as `VAULT_CACERT` is a usage error.
- Under a filter the `consumption.total` finding states the reported and the filtered count; the entitlement still uses the reported total.
- Threshold compare uses integers; output escaping (terminal control characters, Markdown backslash, CSV formula prefixes); dead `emit` removed.

## Parked for the serve phase

From the final review's can-wait list. Do the first two before `vtbx serve` exists.

- Cap the size of a Vault response body (client reads it whole today).
- Give unexpected exceptions their own exit code and no stack; today they exit 1, which the contract reserves for a `fail` finding.
- Config: an address with a path prefix loses the prefix; `ftp:` gets a generic error; `[::1]` is rejected as non-loopback.
- Doctor: a node answering 307 or 403 on health can be picked as a cluster's check target when no node is active; seal-status non-200 shows as "HTTP n"; `--top` and `--csv-locale` are ignored.
- Consumption: numeric strings count as 0; the old schema is not run through `countClients` in tests; entitlement evidence lacks the status; an empty `source` string is kept; `deleted*` also matches `deletedfoo/` (as the brief asked).
- Clients: the InputError branch always says "no by_namespace".
- Live harness: `live.sh` treats any exit other than 2 as data; "not comparable" exits 1 like a mismatch; no CLI-level test for that exit; `scripts/same-data.ts` echoes the parser message for its own report files.
- Tests: no CLI tests for unreachable, `--timeout` or the no-token wiring; the 429 and body-stall tests would not catch the old code; fake-vault timers are not cancelled; one mkdtemp folder is not removed; the diff CSV test checks only the namespace cell.
- Cosmetics: help grep misses digits and hyphens; VERSION parse is untyped; unused `more` test parameter; `clusterWide` return type; `any` in `consumption()`; usage line indent; a leftover test title.

## Serve: save and static UI (2026-12-18)

- `src/api/saved.ts`: Save, saved list and reader under `reports/saved/<label>/`; `src/api/static.ts`: static UI with SPA fallback and shared realpath containment.
- `ApiError` lives in `router.ts` (re-exported from `server.ts`), so `runs.ts` and `saved.ts` do not import the server.
- Responses carry `content-length`; static answers use `ApiResponse.body`.
- Tests: `test/api-saved.test.ts`; the run-cache eviction test now downloads one of run b's own files.
- The URL parser folds `/%2e%2e/` before routing, so such a path reaches the SPA fallback and cannot leave `uiDir`.
