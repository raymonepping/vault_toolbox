# Usage

Run `vtbx` as `node src/cli.ts <command>` (or `alias vtbx="node $PWD/src/cli.ts"`), or `make <command> ARGS="..."`.
Examples write `vtbx`. Every command reads only, except `vtbx reader` (three writes, listed under `reader`)
and the report files that `--out`, `check` and Save write locally.

## Commands

| Command | What it does | Token |
| --- | --- | --- |
| `add ID --addr URL...` | Health-probes a Vault and saves it as a target | none |
| `targets` | Lists saved targets and whether each has a token file | none |
| `reader ID` | Mints the read-only token into the target's token file | admin, `$VAULT_TOKEN` |
| `check ID` | `doctor` plus client counts for this month and the 12 months before it, reports in `reports/ID/` | reader |
| `doctor` | Health per node and per cluster | reader, optional |
| `clients` | Client counts for a window, optional entitlement | reader |
| `consumption count\|diff\|namespaces` | Analyses activity exports, no Vault needed | none |
| `serve` | Local API and UI on `127.0.0.1:18860` | sign-in key |

Typical first run: `add`, `reader`, `check` (section "Add a Vault"). After that, `check ID` again whenever you want
fresh numbers, and `reader ID` again when the token expires (24h by default, at most 768h).

## Configuration

- Addresses: `--addr URL` (repeatable), else `VTBX_ADDRS` (comma separated), else `VAULT_ADDR`.
- Token: `VAULT_TOKEN_FILE` (preferred) or `VAULT_TOKEN`. A token is never printed.
- `https` needs `VAULT_CACERT`. `http` only for `127.0.0.1`, `localhost` or `[::1]`; any other scheme is a usage error that names it.
- `VAULT_SKIP_VERIFY` set to anything truthy is a usage error.

Exit codes: 0 no `fail`, 1 any `fail`, 2 usage or input error, 3 unexpected error. A write failure with `--out` also exits 2, after stdout was printed.
`VAULT_CACERT` must be a readable file. Reports carry `kind`, finding ids `<instrument>.<check>` and subjects
`<node address>`, `cluster:<name>` or `report`; see `docs/design.md`. `--out` removes this report's old CSV and Markdown files; other files stay.

## Flags

Common to `doctor` and `clients`: `--addr URL`, `--namespace NS`, `--timeout MS`.
Output: `--json` prints the report as JSON, `--no-color`, `--out DIR` writes the report files.
A flag the command does not use (`doctor --top`, `serve --addr`) is a usage error (exit 2).
An address keeps its path prefix (`https://gw.example/vault`), so a Vault behind a reverse proxy path works.
When `VAULT_TOKEN_FILE` is readable by group or others, `doctor` and `clients` add an `info` finding
`<instrument>.token_file_mode` with the hint `chmod 600 <path>`.

### doctor

```sh
node src/cli.ts doctor --addr https://localhost:18701 --out reports
```

Writes `doctor.json` and `doctor.md`. Without a token the authenticated checks are skipped with a `warn`.

Nodes are grouped by cluster name. The token, licence, mount and auth checks run once per cluster, on its
active node, whatever the address order. A cluster that rejects the token while another accepts it gets one
`info` finding `doctor.token_scope`; if no cluster accepts it, `doctor.token` fails. Repeated addresses count once.
A DR secondary is `info`, and its cluster skips the token call (one `doctor.token_scope` info says so).
Results of those checks are in `data.checks`, one entry per cluster with `from` (the node that answered).
Clusters are checked at once, and so are a cluster's licence, mounts, auth methods, autopilot and audit devices. The
health, seal, seal health and token calls of one node run one after another, so a node that hangs after answering health
can cost up to four timeout windows (the authenticated calls after the token share one).

The checks for what breaks running clusters:

| Check | Where | Needs | `fail` | `warn` |
| --- | --- | --- | --- | --- |
| `tls_cert` | each https node | nothing | certificate expired | under 30 days left |
| `seal_health` | each node, `sys/seal-backend-status` | nothing | a seal backend is unhealthy | |
| `replication_dr`, `replication_perf` | each cluster, `sys/replication/status` | nothing | a secondary disconnected, a secondary not streaming | catching up (merkle), a primary with no secondaries |
| `autopilot` | each cluster, `sys/storage/raft/autopilot/state` | `read` | autopilot unhealthy (names the servers) | failure tolerance 0 with more than one voter |
| `audit` | each cluster, `sys/audit` | `read`, `sudo` | | no audit device enabled |

A 404 on any of them (an older Vault, or Community without the feature) is an `info`, and so is the `400` the
active node of a DR secondary gives for `sys/seal-backend-status` (its standbys still answer). A 403 is a `warn` whose hint
says to rerun `vtbx reader`, which writes the current policy. Two limits: a transit seal's token TTL lives on the seal
Vault, so doctor sees the seal only once it is unhealthy; and Vault has no read-only call that says whether an audit
device is still writing, so `audit` lists the devices and nothing more.

### clients

`--start WHEN`, `--end WHEN` (default: the last full window), `--filter F`, `--entitlement N`,
`--top N` (default 10), `--out DIR`, `--csv-locale en|eu`. Needs a token.

With `--out` it writes `clients.json`, `clients.md`, CSVs and `activity-<start>_<end>.json`,
the export that `consumption` reads. The file is named after the window you asked for; its content is the
window Vault answered.

Vault may answer for a wider window than asked (it aligns the activity query to its own periods). The
report window (`target.start`, `target.end`) is the one Vault answered; the requested one is in
`target.requested_start` and `target.requested_end`, and an `info` finding `clients.window` names both
when they differ. A month that shows more clients than the window total is a `warn`
(`consumption.month_over_total`): Vault's months and total disagree, and the toolbox does not pick one.
The activity query gets its own 120 s timeout (or `--timeout`, if longer) and is not resent on timeout.

The default window is the last 12 full UTC months and excludes the current month, so a lab
started this month shows "no activity". Pass `--start` and `--end` to
cover this month. `WHEN` is `YYYY-MM-DD` (read as UTC; for `--end` the last second of that day) or an
ISO time with `Z` or an offset such as `+01:00`. A time without a zone is a usage error. The reader token becomes a non-entity client on first use, so the toolbox
itself adds 1 to the count.

### consumption

```sh
node src/cli.ts consumption count --file activity.json --entitlement 1000
node src/cli.ts consumption count --file activity.json --utilization utilization.json --entitlement 1000
node src/cli.ts consumption diff --old a.json --new b.json
node src/cli.ts consumption namespaces --file activity.json --suggest-threshold 1
```

- `count --file F [--filter F] [--entitlement N] [--utilization F] [--top N] [--out DIR] [--csv-locale en|eu] [--json]`
- `diff --old F --new F [--filter F] [--top N] [--out DIR] [--csv-locale en|eu] [--json]`
- `namespaces --file F [--filter F] [--suggest-threshold PCT] [--out DIR] [--json]`

The Markdown files of `consumption` (`--out`) are written to hand back to whoever sent the export: a summary in
sentences first (the period, the total by kind, the entitlement when given), then the points to check, the tables
(months as `YYYY-MM`) and how it was counted. They name the export by its file name only, never its folder. The JSON
keeps every finding; the CSV files keep every row.

`--utilization F` reads the licence utilization bundle (`vault operator utilization -output=F`; the
`sys/utilization` API answer and the bare base64 bundle work too) and puts its client figures next to the export's
month rows: this month's estimate and last month's complete count, from the newest snapshot in the bundle. Each month
is a finding, `consumption.licence_current_month` and `consumption.licence_previous_month`: `ok` when the numbers are
equal, `warn` when they differ (the detail says from when the snapshot is), `info` when the export has no row for
that month. The Markdown gains a "Licence figure" section. The bundle's licence and customer ids are never read
into the report. Vault snapshots at most once a day and once at first start, so a bundle can predate the activity
in an export taken later the same day: that shows as a `warn` for this month, which is the point of the check.
`docs/customer.md` is the page to send a customer: the least policy, both commands, what each file holds.

A bad filter regex or a file that is not JSON exits 2 and writes nothing. The error names the file, never its content.
A count given as a numeric string (`"12"`) counts as its number, with a `warn` `consumption.numeric_strings` saying
how many fields were strings. Any other non-number in a count field exits 2 and names the field path.

Filter files are trusted operator input: their patterns are regular expressions run on every namespace
name. A filter holds at most 200 patterns of at most 256 characters each; above that it exits 2. The caps bound size, not backtracking, so read a customer's filter before you use it.
`namespaces` groups only Vault's own `deleted namespace "<id>"` names under `deleted namespace`; a real
namespace such as `deleted_audit/` keeps its own prefix.

## Add a Vault

Save a Vault once, then run the instruments against it by id.

```sh
vtbx add lab --addr https://127.0.0.1:8200 --ca ca.pem   # checks sys/health, saves config/targets.json (untracked; add creates it, or copy config/targets.example.json)
vtbx targets                                             # one line per target: token file, present or missing, open
VAULT_TOKEN=<admin token> vtbx reader lab                # writes the reader policy and role, mints a token into the token file
vtbx doctor --target lab
vtbx clients --target lab
```

- `add` needs no token and writes only the targets file (atomic, sorted by id). It exits 2 and writes nothing when no
  address answers, the id is not `^[a-z0-9_-]+$`, the address breaks the TLS rules, or the file is invalid.
- With one cluster that has an active node, `add` stores its address as `primary`. With several, pass `--primary URL`.
  `clients --target` asks the primary; `serve` ignores it.
- `--entitlement N` stores the number of clients the licence allows; `check` compares it with this month's answer.
- `--token-file` defaults to `.secrets/<id>-reader-token`. `--target` cannot be combined with `--addr` or `VTBX_ADDRS`.
- `--targets FILE` works on all of these. Only `add` creates the file; a missing file counts as no targets, so `serve` starts with an empty list.

### `reader`

`vtbx reader ID [--ttl 24h] [--print] [--targets FILE]` mints a reader token with an admin token from `$VAULT_TOKEN`
(`VAULT_TOKEN_FILE` stays the reader's). Only `reader` writes, and only these three things, in this order:

1. the policy `vault-toolbox-reader` (the file under `policy/`);
2. the token role `vault-toolbox-reader` (`orphan`, not renewable, `token_explicit_max_ttl` = `--ttl`, no default policy);
3. the mint through `auth/token/create/vault-toolbox-reader`.

- It uses the target's `primary` and refuses (exit 2) a node that is not active or is a DR or performance secondary.
  Without a `primary`, re-run `vtbx add --primary`.
- One `sys/capabilities-self` check comes first. A missing right exits 2, names the path, prints the commands, writes nothing.
- Without `VAULT_TOKEN`, or with `--print`, it only prints the commands and exits 0. No call is made.
- `--ttl` is `<n>h` or `<n>m`, 10m to 768h, default 24h. The output shows the TTL Vault answered.
- The token goes to the target's token file (default `.secrets/<id>-reader-token`, mode 600, folder 700) through a temp
  file and a rename, so a symlink there is replaced, never followed. An old token is not revoked.
- A failure after step 1 or 2 exits 1 and names the done and failed steps. The steps are idempotent: run again.
- `VAULT_TOKEN` with whitespace or a control character is a usage error (exit 2) before any call. The token is never printed.
- Step 1 reads the policy first: if one of that name exists and differs, the success line says it was replaced.
- Use a short-lived admin token, not a root token, and unset `VAULT_TOKEN` afterwards: it sits in the shell's
  environment while `reader` runs. A scoped token needs `create` and `update` on the policy, the role and
  `auth/token/create/vault-toolbox-reader`; it does not need the reader policy itself, because the mint goes through
  the role. `vault/policies/disposable-admin.hcl` in vault_disposable is a working (broader) example: it also seeds.

## Check a target

```sh
node src/cli.ts check ID [--out DIR] [--targets FILE]
```

One run for a saved target: `doctor` on every address, `clients` for this month (UTC) and for the last 12
full months on `primary`, and a `consumption count` on each export. Reports go to `reports/ID/` (or `--out`):
`doctor.*`, `this-month/` and `last-12-months/`. A run replaces the files of its previous run.

The token is the target's token file when it exists, else `$VAULT_TOKEN`, else none; with none the clients steps
are skipped. A rejected token file is never retried with `$VAULT_TOKEN`. The summary is at most 6 lines:

```text
vault_sync   healthy: 2 clusters, 4 nodes, 0 fail, 0 warn
this month   5 clients in 2026-12 (Vault answered 2026-06-01 to 2026-12-31: 7)
prior 12 mo  0 clients, 2025-12-01 to 2026-11-30
reports      reports/vault_sync/
```

- `this month` is the current UTC month's row. Vault often answers a one-month query with its whole period;
  the period and its total then follow in brackets. Without a month row in the answer, the line gives the period
  total and says so.
- `prior 12 mo` is the 12 full months before this one, so it never includes this month's clients.
- With an `entitlement` on the target, a line such as `entitlement  32 of 100 clients, under by 68 (2026-06-01 to
  2026-12-31)` compares it with the window Vault answered for this month, usually its whole period. Over is a `fail`.
- A rejected token (403 or 412, usually a reader token past its TTL) is a stale credential, not a sick cluster:
  `check` turns that `doctor.token` fail into a `warn`, skips the clients steps and ends with one line,
  `token rejected (expired or revoked?): run vtbx reader ID`. Run alone, `doctor` still reports it as a `fail`.

Exit 1 when any report has a `fail`, 2 for an unknown id, a bad targets file or a target without `primary`.

## Reader policy

`policy/vault-toolbox-reader.hcl` grants `read` on exactly eight paths: `sys/license/status`,
`sys/mounts`, `sys/auth`, `sys/internal/counters/activity`, `sys/internal/counters/config`,
`auth/token/lookup-self`, `sys/storage/raft/autopilot/state` and `sys/audit`. `sys/audit` also needs `sudo`, which
Vault requires to list audit devices; no path allows create, update, delete or list. Health, seal-status,
seal-backend-status and replication status are unauthenticated. A token minted before 2026-12-24 lacks the last two
paths: `doctor` shows a `warn` for each until `vtbx reader` runs again.

## Mint a reader token by hand (key_rotation lab)

`vtbx reader` and `scripts/mint-reader.sh` are the usual way. This is the manual mint `make live` was built on.
The token is minted on vault-1 (Enterprise, 18701). vault-s (Community, 18700) is a separate
cluster where this token is not valid, so it only gets the unauthenticated checks. Use a token you
already hold with rights to write policies and create tokens.

```sh
export VAULT_ADDR=https://localhost:18701
export VAULT_CACERT=../key_rotation/vault-tls/ca-chain.pem
vault policy write vault-toolbox-reader policy/vault-toolbox-reader.hcl
mkdir -p .secrets
(umask 077; vault token create -policy=vault-toolbox-reader -ttl=24h -field=token > .secrets/reader-token)
chmod 600 .secrets/reader-token
```

Keep the token file readable by you only (`chmod 600`). `.secrets/` is never committed.

### `scripts/mint-reader.sh`

`VAULT_TOKEN=<admin token> scripts/mint-reader.sh --addr URL [--ca FILE] --out FILE [--ttl 24h]` does what `vtbx reader`
does with the `vault` CLI only: the same capability preflight (a missing right exits 2 and names the path, nothing
written), the same policy, role and mint, and the same `--ttl` range (10m to 768h). The token goes to `--out` through a
mode 600 temp file and a rename, so an existing file or symlink is replaced. The token is read from the environment,
never from argv or printed. `vtbx reader --print` shows this line first.

## make live

Needs key_rotation up (`make up` there) and the token above. `make live` runs `scripts/live.sh`:

1. Reads `.env.example` (`VTBX_ADDRS`, `VAULT_CACERT`, `VAULT_TOKEN_FILE`). Exits 2 if the token file is missing or empty.
2. Runs `doctor`, `clients` and `consumption count` on the `clients` export into `reports/live/`.
3. Runs `doctor --json` a second time and compares the two `data` blocks with `scripts/same-data.ts`.
   Only `skew_s` and `checks[].token.ttl_s` may differ.

Findings (exit 1) are data and the run continues. Exit 2 from a step stops the run with exit 2; any other exit
(3, an unexpected error) stops it with exit 1. A report with no `data` to compare is an input error (exit 2), not a
mismatch. The script prints one line per step with its exit code. Exit: 2 usage or input error, 1 data mismatch or a
crashed step, else 0.

## vtbx serve

```sh
make ui-build
make serve ARGS="--targets config/targets.json"
```

A local read-only HTTP API on `127.0.0.1` plus the built UI from `ui/.output/public` (without a
build, `GET /` says `UI not built: run make ui-build`). It binds loopback only. Stop it with Ctrl-C.

Flags:

- `--port N`: listen port, default `18860`. A port in use exits 2.
- `--targets FILE`: targets file, default `config/targets.json` (untracked; a missing file is an empty list, so run `vtbx add` or copy `config/targets.example.json`) (relative to the repo root; a given path is relative to the current directory).
- `--dev-ui-port N`: for `make ui-dev` only. Also accepts Host and Origin from the Nuxt dev server
  on that port, so it can proxy `/api`. Use plain `make serve` otherwise.

Sign-in: every `/api` route except `GET /api/health` and `/api/session` needs a session. The key is
`.secrets/serve-token` in the repo root: 64 hex characters, created on first start with mode 600.
Serve prints the file's path, never the key. The key sits in `.secrets/` next to the reader tokens: sign-in keeps out
browser pages and local users who cannot read that folder, not someone who can (they could read the reader token too).
Serve is for one user on one machine. A key file readable by group or others, empty or
malformed stops serve with exit 2 (`chmod 600 <path>`, or delete it to get a new key). `make open`
(macOS) copies the key to the clipboard and opens `/login` on port 18860 (`make open VTBX_PORT=N` for
another); paste it there. The key stays on the clipboard and Universal Clipboard may sync it to your
other Apple devices: copy something else after you paste. The UI keeps the session id in the
browser's localStorage for this origin and sends it as the `X-Vtbx-Session` header; it lasts 12 hours,
held in memory (a restart signs everyone out; at most 32 sessions). The key is read at start: a restart picks up a replaced key. In the UI, a page
that gets `401` (no session, or an expired one) goes to `/login` and back after sign-in, downloads included;
Sign out sits in the topbar.

Trust boundary: the Host and Origin guard stops other browser origins, and the key stops other
local accounts and processes that cannot read a mode-600 file. The session is origin-scoped: browsers
share cookies across every port of a host, but localStorage only with the same scheme, host and port,
so a page on another local port cannot read it. Root can read the key file. Traffic is plain
HTTP on loopback, so this is not protection against an attacker with root or a debugger on the host.

### Targets file

```json
{ "targets": [
  { "id": "key_rotation", "label": "key_rotation",
    "addrs": ["https://localhost:18701", "https://localhost:18700"],
    "ca_cert": "../key_rotation/vault-tls/ca-chain.pem",
    "token_file": ".secrets/reader-token" }
] }
```

`vtbx add` writes this file for you; edit it by hand only to fix a value.

- `id`: required, unique, `^[a-z0-9_-]+$`.
- `label`: shown in the UI; defaults to `id`.
- `addrs`: required, a non-empty list of node addresses (same rules as `--addr`).
- `ca_cert`: CA file for `https` addresses.
- `token_file`: required (`add` sets `.secrets/<id>-reader-token`). Relative paths are read from the repo root;
  `add` stores a `ca_cert` inside the repo as a relative path and one outside it as an absolute path.
- `primary`: optional, the active node `reader`, `clients --target` and `check` use; `add` sets it.
- `entitlement`: optional, a positive whole number of clients; `check` adds an `entitlement` line and a
  `consumption.entitlement` finding (`ok` under, `warn` exactly at, `fail` over).

A bad file stops serve with exit 2 and names the problem. A token file that is missing or empty
shows as `token missing` in the UI: Health still runs the checks that need no token, Clients is
disabled for that target. The server checks only that the file exists, is not empty and whether
group or others can read it (`token_file_open`); it reads the token per run and never returns it.

### Save

Save is the only write. It stores the server's copy of a run under `reports/saved/<label>/`:
the report JSON plus its Markdown, and CSV files where the instrument has tables (doctor has none;
a Clients run also writes its activity export as `<base>-activity.json`).
Uploaded consumption exports are never written. A label is 1 to 64 letters, digits, spaces, dots,
dashes or underscores; spaces become `_`. A label folder that is a symlink is refused. Saving the
same run to the same label again overwrites it; a different run saved in the same second keeps
both. The Saved screen lists and opens these reports, read-only.

Uploads: each export (and the filter) may be up to 32 MiB; the UI refuses a bigger file before
reading it. A diff sends both exports in one request, capped at 65 MiB (two 32 MiB exports plus the wrapper).

Routes, error bodies and the full Save and path rules: `docs/api.md`.

## Test Vault and `make e2e`

A throwaway one-node Vault Enterprise, container `vtbx-vault` (prefix `vtbx-`), on `https://127.0.0.1:18870`.

```sh
make test-vault-up LICENSE_ENV=path/to/.env   # reads VAULT_LICENSE from that file (default .env), never prints it
make test-vault-down                          # removes the container, .secrets/test-vault-root, .build/test-vault/
make e2e LICENSE_ENV=path/to/.env             # add, reader, login, check, script mint, two refusals; KEEP=1 keeps it
```

The dev root token is in `.secrets/test-vault-root`, the CA in `.build/test-vault/ca.pem`. `make e2e` keeps its
targets file and reports under `.build/e2e/` and exits 0 only when every step prints `ok`.

## Example: vault_disposable

[vault_disposable](https://github.com/raymonepping/vault_disposable) is a one-node Vault Enterprise 2.2.2 on Raft
with TLS (container `vdsp-vault_1` on `https://127.0.0.1:18880`), kept for this toolbox. Unlike the test Vault above
it keeps its data between `make down` and `make up`, revokes its root token at bootstrap, and has a seed script that
fills it with synthetic numbers.

```sh
cd ../vault_disposable
make up                 # first run: TLS, init, unseal, admin token in .secrets/admin-token, root revoked
make seed               # 3 namespaces, KV secrets, userpass users, AppRole apps, non-entity tokens
make show               # prints the three commands below with this machine's paths
```

```sh
vtbx add disposable --addr https://127.0.0.1:18880 --ca ../vault_disposable/.build/tls/ca.pem
VAULT_TOKEN="$(cat ../vault_disposable/.secrets/admin-token)" vtbx reader disposable
vtbx check disposable
```

With the default seed (5 users, 3 apps and 2 tokens in each of the root, `retail` and `logistics` namespaces) the
run on 2026-12-24 printed:

```text
disposable   healthy: 1 cluster, 1 node, 0 fail, 0 warn
this month   32 clients in 2026-12 (Vault answered 2026-06-01 to 2026-12-31: 32)
prior 12 mo  0 clients, 2025-12-01 to 2026-11-30
```

24 entity clients (the users and apps) and 8 non-entity clients: the 6 seeded tokens, the admin token and the
reader token. Raise the numbers with `make seed ARGS="--users 20 --apps 5 --tokens 3"`; a rerun with the same
numbers adds no clients, because the names are fixed. `make reset` gives a fresh, empty Vault.
