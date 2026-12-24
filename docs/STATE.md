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

- `policy/vault-toolbox-reader.hcl`: six `read` paths, nothing else (eight since 2026-12-24: autopilot `read`, `sys/audit` `read` and `sudo`).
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

## Parked list (rewritten after the final fix wave, 2026-12-18)

Each bullet below was re-read in the code or re-run on 2026-12-18 after the fix wave, unless it says
"not re-checked".

Done:

- Vault response body cap: 16 MiB, "response too large (over 16 MiB)" (`src/vault/client.ts`, `MAX_BODY`).
- Unexpected exceptions: exit 3 with `unexpected error: <message>` on stderr, no stack (`src/cli.ts`).
- `VERSION` is typed `string` (`src/contract.ts`).
- Usage lines are aligned under `usage: ` (`src/cli.ts`).
- `clusterWide` no longer exists (`src/instruments/doctor.ts`): no longer relevant.
- An address keeps its path prefix; two prefixed addresses on one host stay two nodes (`client.ts`, `config.ts`; tests in `client.test.ts`, `config.test.ts`).
- `doctor --top` and `--csv-locale` (and any flag a command does not read) are a usage error, exit 2 (`cli.ts` `FLAGS`; `cli.test.ts`).
- Numeric strings in count fields count as numbers with a `warn`; other non-numbers are an input error naming the field path (`normalize.ts`; `run-inputs.test.ts`).
- The empty `source` string: an empty `export_name` now falls back to `upload` (`runs.ts`).
- `deleted*` no longer matches `deletedfoo/`: only `deleted namespace ...` joins the `deleted namespace` group (`consumption.ts`; `consumption-diff.test.ts`).
- The clients unexpected-answer branch now says what the parser said (`clients.ts`).
- `as any` in `src/app/run.ts` (2) and `any` in `src/api/targets.ts` (2): replaced with real types.
- The unused `more` parameter in `test/doctor.test.ts`: removed.
- Test temp folders: every test file removes its folders (`after` or `finally`); a full `npm test` leaves 0 new `vtbx-*` folders in `$TMPDIR` (counted before and after).
- `[::1]` counts as loopback for `http`; `ftp:` and other schemes get their own error naming the scheme (`config.ts`; `config.test.ts`). Closed 2026-12-24.
- A node answering 307 or 403 on health is no longer its own group: it gets no token call and an info `token_scope` finding (`doctor.ts`; `doctor.test.ts`). Closed 2026-12-24.
- Bob's review (`article/bobs_opinion.md`, 2026-12-24): a 403 on `lookup-self` now hints at expiry and `vtbx reader`;
  a test allows only `src/app/reader.ts` to import `VaultWriter` (`test/writer-fence.test.ts`); `reader` reads its policy
  before the PUT and says when it replaced a different one; `docs/usage.md` says which admin token to use and what
  sign-in does not protect. Closed 2026-12-24.

- Doctor: a non-200 answer (seal-status, licence, mounts, auths) shows Vault's first error after the status, one line, at
  most 120 characters (`doctor.ts` `guard`; `doctor.test.ts`).
- Consumption: the old schema runs through `countClients` in a test (`consumption-count.test.ts`); the entitlement
  evidence carries `status`.
- Live harness: `same-data.ts` exits 2 for a report without data (was 1, like a mismatch); `live.sh` stops on any
  step exit other than 0, 1 and 2 with exit 1; a CLI-level test pins the comparator's exits (`same-data.test.ts`).
- Tests: CLI tests for an unreachable Vault, `--timeout` and the no-token path (`cli.test.ts`); the fake Vault cancels
  delayed answers on `close()`, with a test; the diff CSV test checks the header and every cell of two rows.
- Proven red by mutation on 2026-12-24 (code broken on purpose, test run, code restored): no 429 retry; a timeout that
  covers headers only (the body-stall test then hangs instead of passing); `noToken` not wired; `--timeout` ignored;
  clients rethrowing an unreachable Vault. Each new test also failed against the old code before its fix.
- Cosmetics: `make help` matches digits; `Record<string, any>` is gone from `src` (`cli.ts` types its flags from the
  `parseArgs` options; the body helpers return `Record<string, unknown>`); the `fixN:` test title prefixes are gone;
  `make verify` runs shellcheck, and every script is clean.

Still open: none (2026-12-24).

Decisions and evidence after Bob's review of 69bcbae (2026-12-24):

- `doctor.ts` is 275 lines. Kept as one file: the growth is the new checks (Vault's error text, the unreadable-health
  node), it has no `any` left, and a split would move code without fixing a fault. Revisit if it passes about 350.
- Live, not only against the fake Vault, on 2026-12-24 after the changes: `make e2e LICENSE_ENV=../vault_disposable/.env`
  9 of 9 ok; `vtbx reader disposable` against vault_disposable after hand-editing `vault-toolbox-reader` printed
  "(replaced a different policy of that name)", and a rerun with the policy unchanged printed nothing extra;
  `doctor` with a fake token printed the new expiry hint.
- The close-out commit 69bcbae holds 24 files. It is pushed to public `main`, so it stays as it is; later work goes
  in one commit per topic.
- key_rotation's reader token (minted 2026-12-18, 24 h) has expired. Re-minting needs a key_rotation admin token:
  `VAULT_TOKEN=... vtbx reader key_rotation`. Its saved target has no `primary`, so `check key_rotation` is a usage error
  until `vtbx add key_rotation --primary https://localhost:18701 ...` sets one.

`check` headline and expired token (2026-12-24, from `article/claude_opinion.md`, a private review):

- The summary said "this month 32 clients (Vault answered 2026-06-01 to 2026-12-31)" above "last 12 mo 0 clients":
  a seven-month window under a one-month label, and 12 months smaller than one. Now `this month` is the current
  month's row with Vault's window and total in brackets, and `prior 12 mo` names its dates. Kept the folder name
  `last-12-months/` so existing report paths stay.
- A reader token past its 24 h TTL made every lab target red the next day. `check` now treats a 403/412 on
  `lookup-self` as a stale credential: a `warn`, the clients steps skipped, one hint line, exit 0 when nothing else
  fails. `doctor` alone keeps the `fail`: there the token is what you passed, and a rejection is a real error.
- Live on 2026-12-24: `check disposable` printed "this month 32 clients in 2026-12 (Vault answered 2026-06-01 to
  2026-12-31: 32)" and "prior 12 mo 0 clients, 2025-12-01 to 2026-11-30". `check key_rotation` (expired token, a
  scratch targets copy with `primary` set) printed "healthy: 2 clusters, 2 nodes, 0 fail, 2 warn", both windows
  "skipped, token rejected", the one hint line, exit 0; before, the same token gave 2 fails and exit 1.

Entitlement, doctor checks and export reports (2026-12-24, the rest of the same review):

- Entitlement: an optional `entitlement` on the target (`vtbx add ID --entitlement N`). `check` passes it to this
  month only, because Vault answers that query with its own period, the one a licence counts; the `prior 12 mo`
  window ends before this month and is not compared.
- doctor gains `tls_cert`, `seal_health`, `replication_dr`/`replication_perf`, `autopilot` and `audit`. Measured
  before building: `sys/replication/status` and `sys/seal-backend-status` answer 200 without a token on 2.2.2 and
  2.0.4; `sys/storage/raft/autopilot/state` and `sys/audit` answer 403 to the old reader token. After the policy
  change, `read` is enough for autopilot and `read` plus `sudo` for audit. Community 2.0.4 answers replication with
  one top-level `mode`. key_rotation's vault-1 reports its transit seal `healthy` with `fully_wrapped: false`; doctor
  does not grade `fully_wrapped`, its meaning for one seal is not clear enough to call it a fault.
- Not built: the transit seal token's TTL. It lives on the seal Vault, out of reach of this Vault's reader token;
  `seal_health` sees the seal once it has failed. An audit device that stopped writing has no read-only signal.
- `doctor.ts` stayed at 266 lines: the shared helpers moved to `doctor-base.ts`, the new checks live in
  `doctor-ops.ts` (121 lines).
- Export reports: the consumption Markdown is now `src/render/handover.ts`, written for the person who sent the
  export. Doctor and clients Markdown are unchanged lab output. The source is shown as a file name only.
- Live on 2026-12-24: `vtbx reader disposable` replaced the policy; `doctor --target disposable` 11 ok, 5 info, 0 warn,
  0 fail with "1 device: file/ (file)", "healthy, 1 voter, failure tolerance 0", "shamir healthy", "expires in 396
  days (2028-01-25)", "replication disabled". `doctor --target key_rotation` (expired token): "transit healthy" on
  18701, both TLS certificates 745 days. `check disposable` with `entitlement: 100` in a scratch targets copy:
  "entitlement  32 of 100 clients, under by 68 (2026-06-01 to 2026-12-31)", exit 0.
- `make verify` 290/290 (tsc, shellcheck, gitleaks clean), `make ui-test` 94/94,
  `make e2e LICENSE_ENV=../vault_disposable/.env` 9 of 9 ok.

UI build reviews (plan `docs/superpowers/plans/2026-12-18-vtbx-serve-ui.md`), copied from the build ledger because
`.superpowers/sdd/` (git-ignored scratch) no longer holds it. Task 3's end tree was a placeholder in the ledger line;
1a7d36d is where Task 4 starts:

```text
Task 1: complete (trees c74bea5..ce7e402, review clean after fix round 1; 119/119)
Task 2: complete (trees ce7e402..4564d62, review clean after fix round 1; 142/142)
Task 3: complete (trees 4564d62..1a7d36d, review clean; 155/155)
Task 4: complete (trees 1a7d36d..e8e0565, review clean; 168/168)
Task 5: complete (trees e8e0565..ce5cbfb, review clean after 1 fix round; ui-test 23/23, verify 171/171)
Task 6: complete (trees ce5cbfb..b784ed5, review clean after 1 fix round; ui-test 41/41)
Task 7: complete (trees b784ed5..4a26cc3, review clean after 2 small rounds; ui-test 63/63, verify green)
Task 8: complete (trees 4a26cc3..2b77b39, review clean after 1 fix round; ui-test 71/71)
Task 9: complete (trees 2b77b39..a26f66e, 2 Importants carried to final wave)
```

## Final fix wave (2026-12-18)

From the final review (Important 1 to 4, Minor 5 to 14) and the ponytail audit (1 to 15). Each test-first where there was behaviour.

- Save: refuses a label folder that is a symlink or resolves outside `reports/saved/` (400, nothing written or deleted); a case-only clash names the existing label; a different run in the same second gets `_<run id 8>`; the activity export is saved as `<base>-activity.json`; the list parses only saved report names and skips unreadable folders.
- Clients: `target.start`/`end` is the window Vault answered, `requested_start`/`requested_end` what was asked; `info` `clients.window` when they differ. The activity call has a 120 s timeout and is not resent on timeout.
- Consumption: `warn` `consumption.month_over_total`; `warn` `consumption.numeric_strings`; signed percentage in the diff finding; filter caps (200 patterns, 256 characters); `loadFilter` removed (callers use `readFilter`).
- Doctor: licence, mounts and auths run at once per cluster, clusters at once; `data.checks` key order stays fixed.
- Token file: `info` `<instrument>.token_file_mode` with `chmod 600 <path>`; `/api/targets` sets `token_file_open`; TokenFix and usage.md mint with `umask 077`.
- API: body cap 65 MiB (early 413 from `Content-Length`), 32 MiB per document (400 naming the field), a dropped upload ends without a stack, run cache also capped at 256 MiB.
- CSV formula guard covers a leading tab and carriage return.
- UI: the drop zone refuses a file over 32 MiB before reading it; TargetPicker and TokenFix colours from tokens; warn and fail pills get an opaque base under their tint (axe found 4.4:1 on a warn row at 390 after the TokenFix grew a line); UI tests read `test/fixtures/` (the four copies in `ui/tests/fixtures/` are gone).

## Serve: save and static UI (2026-12-18)

- `src/api/saved.ts`: Save, saved list and reader under `reports/saved/<label>/`; `src/api/static.ts`: static UI with SPA fallback and shared realpath containment.
- `ApiError` lives in `router.ts` (re-exported from `server.ts`), so `runs.ts` and `saved.ts` do not import the server.
- Responses carry `content-length`; static answers use `ApiResponse.body`.
- Tests: `test/api-saved.test.ts`; the run-cache eviction test now downloads one of run b's own files.
- The URL parser folds `/%2e%2e/` before routing, so such a path reaches the SPA fallback and cannot leave `uiDir`.

## Phase 2: vtbx serve and the UI (2026-12-18)

Status: built. Tasks 1 to 8 reviewed; Task 9 visual pass and docs done; live proof below.

- `vtbx serve` (`src/api/`): read-only API on `127.0.0.1:18860`, targets from `config/targets.json` (untracked; `vtbx add` creates it, or copy `config/targets.example.json`), Host and Origin guard, run cache of 20, Save under `reports/saved/<label>/`. Routes: `docs/api.md`.
- UI (`ui/`): Nuxt 4 SPA in Vault daylight glass, served by `vtbx serve`. Screens Health, Clients, Consumption and Saved. Contract: `ui/DESIGN.md`.
- Visual pass (Task 9): one batch at 1440x900 and 390x844 in `ui/test-results/screens/`, one fix pass, one confirming round. Fixed: Remove sits on the drop zone's edge in every mode; the diff hero signs the percentage; the topbar wraps its controls on phones instead of cutting the title; Saved links use action blue; exports notice and Save dialog copy.
- Version 0.2.0 (`package.json`, read by `src/contract.ts`).
- Checks: `make ui-test` (typecheck, build, Playwright and axe on every screen) and `make verify`.

## Live proof (phase 2)

2026-12-18 21:15 UTC, `make ui-build && make serve` (0.2.0), headless Chromium at 1440x900 and 390x844,
target `key_rotation` from `config/targets.json` with the 24 h reader token.

- Health: "key_rotation is healthy. 2 clusters, 2 nodes." 0 fail, 0 warn, 7 info, 12 ok.
  `https://localhost:18701` active, 2.0.4 Enterprise, transit seal; `https://localhost:18700` active,
  2.0.4, Shamir; clock skew 0 s on both.
- Clients, default window (2025-12-01 to 2026-11-30): "No client activity in this window." with the
  current-month reason. Expected: the reader token is this month's only client.
- Clients, This month (2026-12-01 to 2026-12-18): "1 client", 0 entity, 1 non-entity, all in `root`
  on `auth/token/`. That client is the toolbox's own reader token.
- Seen live: the month table listed 2026-06 to 2026-12 for a one-month window, and 2026-12 showed
  3 clients against a window total of 1. Fixed in the final fix wave: the report window is now the one
  Vault answered (`clients.window` names both) and the month above the total is a `warn`. Re-run live
  2026-12-18 22:10 UTC after the fix (Health at the same time: healthy, 0 fail, 0 warn, 8 info, 12 ok;
  the extra info is the token-file permissions check): hero "1 client in 2026-06-01 to 2026-12-31", an `info` naming the
  requested and answered windows, and `warn` "2026-12 shows 3 clients; the window total is 1."
- Screenshots: `ui/test-results/live/` (git-ignored).

## Onboarding (0.4.0)

Status: built and pushed (22480f3, docs 84d65e9, 2026-12-24); task reviews and the final whole-branch review clean. `make verify` 263/263, `make ui-test` 94/94. `vtbx add`, `targets`, `reader`, `check`, `scripts/mint-reader.sh`, and the throwaway Vault (`make test-vault-up`, `make e2e`). `config/targets.json` is now local only; `config/targets.example.json` is tracked. `make e2e` ran green on 2026-12-24 (`LICENSE_ENV=../vault_sync/.env`; vault_toolbox's own `.env` is empty). The output holds no token:

```text
ok up
ok add
ok reader
ok client-login
ok check (0 fail, this month 1 clients)
ok mint-reader.sh (token file replaced, mode 600, check 0 fail)
ok refusal (exit 2, missing capability named, token file unchanged)
ok refusal, script (exit 2, missing capability named, token file unchanged)
ok no dev root in container Cmd
e2e green
```

## Sign-in (0.3.0)

Status: built; task reviews and both final whole-branch review rounds clean. `make verify` 222/222, `make ui-test` 94/94 (2026-12-23). The cross-port cookie finding is fixed by Task 3: the session is the `X-Vtbx-Session` header, kept in origin-scoped localStorage (Raymon's ruling, 2026-12-19). Live check against a running serve passed on 2026-12-23: the open routes, the `401`s, the forged-Host `403`, a cookie-only `401`, the CSP, `nosniff` and `no-referrer`, and no `Set-Cookie`. A live sign-in with the real key also passed: `200` with a 64-hex session and no `Set-Cookie`, `signed_in: true`, targets `200` with the header, sign-out `204`, then `401`.

### Lab runs (2026-12-19 to 2026-12-23)

Each lab started with `make up`. A reader token was minted from the `vault-toolbox-reader` policy (vault_reference: a `tf-admin` token role; vault_sync and vault_balancing: a regenerated root, revoked after, policy deleted). The lab was stopped after the run. Reports are in `reports/labs/<lab>/` (not committed).

| Lab | Nodes | Clusters | Doctor | Clients (Vault widened the window to 2026-06 to 2026-12) |
| --- | --- | --- | --- | --- |
| vault_reference | 10 | 4 (seal, primary, PR, DR) | 0 fail | 1 (2026-12 alone shows 7; the month-above-total warn fired) |
| vault_sync | 4 | 2 | 0 warn, 0 fail | 5 (1 entity, 3 non-entity, 1 secret sync) |
| vault_dance | 4 | 2 | 0 fail (no token) | not counted: root needs two custodians' PGP passphrases at a keyboard |
| vault_balancing | 12 | 7 (3 seals, ams, fra PR, dub DR) | 0 warn, 0 fail | 4 (1 entity, 3 non-entity) |

The runs found a doctor gap, now fixed: DR secondaries were `warn` and got a token call (HTTP 400), and a performance secondary's `412` was a `warn`. DR secondaries are now `info` and skip the token call; a `412` counts as a token not valid on that cluster.

- API (Task 1): `src/api/session.ts` owns the key file `.secrets/serve-token`, the in-memory sessions and `/api/session`; `server.ts` checks the `X-Vtbx-Session` header (never a cookie) after the Host and Origin guard.
- UI (Task 2): `ui/app/pages/login.vue` (no layout, one ink hero, key form), Sign out in the topbar, `useApi` gains `session`, `signIn`, `signOut`, keeps the session id in localStorage `vtbx_session`, sends it on every call, drops it and goes to `/login?next=<page>` on any other `401`. Downloads (`downloadFile`, `downloadSaved`) fetch with the header and save from a blob URL.
- Tests: `ui/tests/signed-in.ts` signs every Playwright context in with the temp stack's key (read in Node, posted with `fetch`, so it never enters a trace) and seeds the session id through `storageState` localStorage; `test.use({ signedIn: false })` starts signed out. `ui/tests/signin.spec.ts` covers redirect and return, wrong key, sign-out revoking the session on the server, a stale stored session going to `/login` and recovering, the field's type and label, and `next` validation; `clients.spec.ts` checks a download sends the header and saves the same bytes, and that an expired session on a download goes to `/login`; axe covers `/login` at 1440 and 390.

## Licence figure, customer page, real-cluster alarms (2026-12-24)

Status: built and proven on 2026-12-24. `make verify` 298/298 (tsc, shellcheck, gitleaks clean), `make ui-test` 96/96, `make e2e LICENSE_ENV=../vault_disposable/.env` green (9 of 9, no `vtbx-` container left). Mutations M4 to M10 (licence match, oldest snapshot, DR-secondary seal 400, handover section, head padding, API bundle, UI bundle) were all caught.

- UI: Consumption, Count takes an optional "Licence utilization bundle" (`ui/app/pages/consumption.vue`), sent as `utilization`; fixture `test/fixtures/utilization-2026.json` (synthetic ids).

- `src/activity/utilization.ts` reads the licence utilization bundle: the `-output` file, the `sys/utilization` answer or bare base64. Newest snapshot, `clientcount.current_month_estimate.type.*` and `clientcount.previous_month_complete.type.*` (Vault 2.2.2 writes only the `.type.*` gauges, no total). Licence and customer ids are never kept.
- `consumption count --utilization F` and the API's `utilization` add `consumption.licence_current_month` and `consumption.licence_previous_month`, `data.licence`, and a "Licence figure" section in the handover.
- `docs/customer.md`, run line by line against vault_disposable. That run found two things the page now says: a window that crosses the billing start (2026-01 to 2026-12 on a licence billed from June) made Vault answer the previous billing period (2025-06 to 2026-05, 0 clients), so the export is taken without dates; and the least-policy token has no default policy, so it cannot revoke itself (1h TTL).
- Learned: Vault takes a utilization snapshot when it first starts (vault_disposable: 14:04:59, seven seconds before the seed) and then at most once a day, so a fresh lab's bundle shows 0 clients for a day. The live comparison showed exactly that, as a `warn` naming the snapshot time; a matching live number needs a bundle taken a day after the seed.
- vault_balancing (12 addresses: 9 cluster nodes and 3 seal Vaults, 6 clusters), without a token: healthy first (one `warn`, the token). Then `make site-down SITE=dub`: `fail` "DR primary: dub-8 disconnected" with the 8201 hint, exit 1. `make site-up SITE=dub`: 0 fail, DR streaming. Then the same for Frankfurt: "performance primary: fra-9 disconnected", then streaming again. The run found one doctor bug, now fixed: the active node of a DR secondary answers `sys/seal-backend-status` with `400 path disabled in replication DR secondary mode`, which was a `warn` and is now an `info`. Then, with Raymon's go: `make root-regen CLUSTER=primary`, `vtbx reader vbal` (orphan, 24h), `make root-revoke CLUSTER=primary` straight after. `doctor` with the reader: 75 ok, 39 info, 0 warn, 0 fail; audit "1 device: file/ (file)", autopilot "healthy, 3 voters, failure tolerance 1". `scripts/compose.sh ams stop vault-3` (a standby): autopilot `fail` "unhealthy: 2 of 3 servers healthy (vault-ams-3)" with the heartbeat hint, exit 1, on the second try (10 s); `start vault-3`: healthy again, exit 0. `check vbal`: healthy, 0 fail, 0 warn, 4 clients this month. The reader policy and role stay on the lab (no token left to delete them); the reader token ends after 24h. The site-down run had left a lab drill open; `make report` closed it. A second `make up` for the seal: `scripts/compose.sh ams stop seal` with the nodes running. About 130 s later `vault-ams-2` was a `fail`, "transit unhealthy since ..." with the seal token hint (Vault checks on its own schedule; the other two nodes had not checked yet). After `start seal` and `make unseal SITE=ams`, Vault itself still said `healthy: false` for about 4.5 minutes, then `true`; doctor followed it to 0 fail. Two Vault 2.2.1 quirks: `unhealthy_since` carries Go's monotonic suffix (`m=+18.77...`), now dropped from the detail; and it read 14:59:32, the node's start, though the seal was stopped around 15:02.
- A3 stranger test (fresh clone from GitHub, README only, against vault_disposable): add, reader, check in about a second, no `npm install` needed; `npm install` and `make verify` in the clone 290/290. Fixed: the README now says `npm install` is only for `make verify` and the UI, and the `check` head line is padded like the labels below it.
