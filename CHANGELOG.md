# Changelog

## Unreleased

- `consumption count --utilization F` (API: `utilization`) puts the licence utilization bundle's client figures
  (this month's estimate, last month complete) next to the export's month rows, as `consumption.licence_*` findings
  and a "Licence figure" section in the Markdown. Licence and customer ids are not read into the report. The UI's
  Consumption, Count takes the bundle as an optional file.
- `docs/customer.md`: what a customer runs and sends (least policy, the activity export for the current billing
  period, the bundle), run line by line against vault_disposable.
- `doctor`: the `400` a DR secondary's active node gives for `sys/seal-backend-status` is an `info`, not a `warn`
  (found on vault_balancing). A seal backend's `unhealthy_since` drops Go's monotonic suffix (`m=+...`).
- `check`: the head line is padded like the labels below it. README: `npm install` is only for `make verify` and the UI.
- `check`: `this month` leads with the current month's row and puts the window Vault answered and its total in
  brackets; the 12-month line is `prior 12 mo` with its dates, so it no longer reads as smaller than one month.
- `check`: a rejected token (403/412) is a `warn` with the `vtbx reader` hint, the clients steps are skipped and the
  summary ends with one line, `token rejected (expired or revoked?): run vtbx reader ID`. An expired reader token no
  longer turns `check` red. `doctor` alone still fails it.
- Targets take an optional `entitlement` (`vtbx add ID --entitlement N`); `check` compares it with this month's answer
  (Vault's period) in an `entitlement` line and a `consumption.entitlement` finding.
- `doctor` checks what has broken running clusters: TLS certificate expiry and seal backend health per node;
  replication state, raft autopilot health and audit devices per cluster. A 404 is an `info`.
- The reader policy gains `read` on `sys/storage/raft/autopilot/state` and `read` plus `sudo` on `sys/audit` (eight
  paths). Rerun `vtbx reader` for an existing target; until then the two checks are a `warn`.
- `consumption` Markdown is a report to hand back with the export: a summary in sentences, the points to check, plain
  tables, how it was counted, and the export's file name without its folder. `consumption.count` data gains `period`
  and, with a filter, `filter`; `consumption.namespaces` gains `period`.
- `doctor`: a 403 on `lookup-self` hints that the token may have expired and names `vtbx reader`.
- `reader` reads the policy `vault-toolbox-reader` before it writes and says when it replaced a different one.
- A test fences `VaultWriter`: only `src/app/reader.ts` may import it.
- `doctor`: a non-200 answer shows Vault's first error after the status (`HTTP 500: ...`).
- `consumption count`: the entitlement finding's evidence carries `status`.
- `scripts/same-data.ts` exits 2 for a report without data; `scripts/live.sh` stops on a crashed step.
- `make verify` runs shellcheck on `scripts/`. `make help` lists targets with digits.
- `http://[::1]` counts as loopback. An address with another scheme (`ftp:`) is a usage error that names the scheme.
- `doctor`: a node that answers 307 or 403 on `sys/health` gets no token call and is not a cluster of its own; an info
  `token_scope` finding says its authenticated checks were skipped.

## 0.4.0 - 2026-12-24

- `vtbx add ID --addr URL ...` saves a target after checking `sys/health`; `vtbx targets` lists them; `doctor` and
  `clients` take `--target ID`. Targets gain an optional `primary` address. `config/targets.json` is shared with `serve` and is now local only
  (git-ignored, a missing file is no targets); `config/targets.example.json` shows the format.
- `vtbx reader ID` writes the reader policy and role and mints a token into the target's token file (mode 600). `vtbx check ID`
  runs doctor and clients and writes `reports/<id>/`. `scripts/mint-reader.sh` mints the same token with the `vault` CLI only.
  `make test-vault-up` and `make e2e` run a disposable Vault Enterprise (`vtbx-vault`) and prove add, reader and check.
- `check` exits 2 before deleting old reports when the target's config is broken (CA gone, token file unreadable), and
  deletes only the exact files it writes. `reader` checks that the token folder is writable before its first write.

## 0.3.0 - 2026-12-19

- `vtbx serve` sign-in: a key file `.secrets/serve-token` (mode 600, created on first start) and a session sent as the
  `X-Vtbx-Session` header (12 h, 32 sessions, in memory). No cookie: browsers share cookies across ports, so the UI
  keeps the session in origin-scoped localStorage. Every `/api` route except `GET /api/health` and `/api/session` is `401`
  without a session; the Host and Origin guard still runs first. Serve prints the key file path, never the key.
  `make open` (macOS) copies the key and opens the login page.
- UI: a `/login` screen (one ink hero, a password-type key field with its label above, the error inline under it)
  and Sign out in the topbar. Any `401` sends the browser to `/login?next=<page>` and back after sign-in. Downloads are buttons that fetch with
  the header and save from a blob.
- `vtbx serve` sends `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer` on every response. Pages get a
  Content-Security-Policy that lets only their own inline scripts run (sha256 hashes taken from the served file);
  API answers get `default-src 'none'`.
- doctor: a DR secondary is `info` and gets no token call (one `token_scope` info says so), and a cluster of only DR
  secondaries is not a missing-active failure. A `412` on the token call means the token is not on that cluster.

## 0.2.0 - 2026-12-18

- `vtbx serve` (`make serve`): local read-only HTTP API on `127.0.0.1:18860` over the three instruments.
  Targets from `config/targets.json` (`--targets`), `--port`, `--dev-ui-port` for `make ui-dev`.
  Host and Origin guard, no CORS, `Cache-Control: no-store`, 65 MiB request cap (32 MiB per export, checked in the
  browser too), JSON error bodies, run cache of 20 runs and 256 MiB.
  Routes in `docs/api.md`.
- Save: the only write, a cached run under `reports/saved/<label>/` with the atomic writer; uploaded exports are never written.
- UI (`ui/`, Nuxt 4, Vault daylight glass): Health, Clients, Consumption and Saved screens, served by `vtbx serve`
  after `make ui-build`. Downloads per run, Save dialog, missing-token fix, Playwright and axe tests (`make ui-test`).
- Vault response bodies capped at 16 MiB; unexpected errors exit 3 with no stack.
- Save refuses a label folder that is a symlink or resolves outside `reports/saved/`; two different runs saved in the
  same second keep both; a clients save names its activity export `<base>-activity.json`; the list parses saved report
  names only and skips unreadable folders.
- Clients: the report window is the one Vault answered (`target.start`/`end`), the requested one stays in
  `target.requested_start`/`requested_end`, with an `info` `clients.window` when they differ. The activity query has
  its own 120 s timeout and is not resent on timeout.
- Consumption: a `warn` `consumption.month_over_total` when a month shows more clients than the window total; numeric
  strings in count fields count as numbers with a `warn` `consumption.numeric_strings`; any other non-number is an
  input error (exit 2) naming the field path. Only Vault's `deleted namespace "<id>"` form joins the `deleted namespace`
  prefix group. The diff finding signs the percentage. Filter files: at most 200 patterns of at most 256 characters.
- Doctor: licence, mounts and auth methods run at once, and clusters run at once, the health, seal and token calls of one node stay sequential, so a node that hangs after health can cost up to three timeout windows.
- Doctor and clients: an `info` `<instrument>.token_file_mode` with `chmod 600 <path>` when the token file is readable by
  group or others; `/api/targets` sets `token_file_open`.
- CLI: a flag the command does not use is a usage error (exit 2). An address keeps its path prefix, and two prefixed
  addresses on one host are two nodes. CSV formula guard also covers a leading tab or carriage return.

## 0.1.0 - 2026-12-18

- Report contract: severities `ok|info|warn|fail`, sorted lists, byte-stable output, exit codes 0, 1, 2.
  `kind` names the data shape (`doctor`, `clients`, `consumption.count`, `consumption.diff`, `consumption.namespaces`).
  Finding ids are `<instrument>.<check>` in snake_case. A subject is a node address, `cluster:<name>` or `report`.
- `doctor`: per-node health, seal, version, clock skew; per cluster (its active node): token, licence, mounts, auth methods. A cluster that does not accept the token gets an `info`, not a `fail`.
- `clients`: client counts per namespace, mount and month, plus the activity export.
- `consumption`: `count`, `diff` and `namespaces` on activity exports, with filter file and entitlement.
- Renderers: human, Markdown, CSV (`en` and `eu` locale); atomic file writer.
- `policy/vault-toolbox-reader.hcl`: six read-only paths.
- `make live` and `scripts/live.sh`: live proof harness, run against key_rotation on 2026-12-18.
- `--start` and `--end` take `YYYY-MM-DD` (UTC) or an ISO time with `Z` or an offset; a time without a zone is refused.
