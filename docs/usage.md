# Usage

`vtbx` is read-only. Run it as `node src/cli.ts <command>` or `make <command> ARGS="..."`.

## Configuration

- Addresses: `--addr URL` (repeatable), else `VTBX_ADDRS` (comma separated), else `VAULT_ADDR`.
- Token: `VAULT_TOKEN_FILE` (preferred) or `VAULT_TOKEN`. A token is never printed.
- `https` needs `VAULT_CACERT`. `http` only for `127.0.0.1` or `localhost`.
- `VAULT_SKIP_VERIFY` set to anything truthy is a usage error.

Exit codes: 0 no `fail`, 1 any `fail`, 2 usage or input error, 3 unexpected error. A write failure with `--out` also exits 2, after stdout was printed.
`VAULT_CACERT` must be a readable file. Reports carry `kind`, finding ids `<instrument>.<check>` and subjects
`<node address>`, `cluster:<name>` or `report`; see `docs/design.md`. `--out` removes this report's old CSV and Markdown files; other files stay.

## Flags

Common to `doctor` and `clients`: `--addr URL`, `--namespace NS`, `--timeout MS`.
Output: `--json` prints the report as JSON, `--no-color`, `--out DIR` writes the report files.

### doctor

```sh
node src/cli.ts doctor --addr https://localhost:18701 --out reports
```

Writes `doctor.json` and `doctor.md`. Without a token the authenticated checks are skipped with a `warn`.

Nodes are grouped by cluster name. The token, licence, mount and auth checks run once per cluster, on its
active node, whatever the address order. A cluster that rejects the token while another accepts it gets one
`info` finding `doctor.token_scope`; if no cluster accepts it, `doctor.token` fails. Repeated addresses count once.
Results of those checks are in `data.checks`, one entry per cluster with `from` (the node that answered).

### clients

`--start WHEN`, `--end WHEN` (default: the last full window), `--filter F`, `--entitlement N`,
`--top N` (default 10), `--out DIR`, `--csv-locale en|eu`. Needs a token.

With `--out` it writes `clients.json`, `clients.md`, CSVs and `activity-<start>_<end>.json`,
the export that `consumption` reads.

The default window is the last 12 full UTC months and excludes the current month, so a lab
started this month shows "no activity". Pass `--start` and `--end` to
cover this month. `WHEN` is `YYYY-MM-DD` (read as UTC; for `--end` the last second of that day) or an
ISO time with `Z` or an offset such as `+01:00`. A time without a zone is a usage error. The reader token becomes a non-entity client on first use, so the toolbox
itself adds 1 to the count.

### consumption

```sh
node src/cli.ts consumption count --file activity.json --entitlement 1000
node src/cli.ts consumption diff --old a.json --new b.json
node src/cli.ts consumption namespaces --file activity.json --suggest-threshold 1
```

- `count --file F [--filter F] [--entitlement N] [--top N] [--out DIR] [--csv-locale en|eu] [--json]`
- `diff --old F --new F [--filter F] [--top N] [--out DIR] [--csv-locale en|eu] [--json]`
- `namespaces --file F [--filter F] [--suggest-threshold PCT] [--out DIR] [--json]`

A bad filter regex or a file that is not JSON exits 2 and writes nothing. The error names the file, never its content.

## Reader policy

`policy/vault-toolbox-reader.hcl` grants `read` on exactly six paths: `sys/license/status`,
`sys/mounts`, `sys/auth`, `sys/internal/counters/activity`, `sys/internal/counters/config`,
`auth/token/lookup-self`. Health and seal-status are unauthenticated.

## Mint a reader token (lab)

The token is minted on vault-1 (Enterprise, 18701). vault-s (Community, 18700) is a separate
cluster where this token is not valid, so it only gets the unauthenticated checks. Use a token you
already hold with rights to write policies and create tokens.

```sh
export VAULT_ADDR=https://localhost:18701
export VAULT_CACERT=../key_rotation/vault-tls/ca-chain.pem
vault policy write vault-toolbox-reader policy/vault-toolbox-reader.hcl
mkdir -p .secrets
vault token create -policy=vault-toolbox-reader -ttl=24h -field=token > .secrets/reader-token
```

`.secrets/` is never committed.

## make live

Needs key_rotation up (`make up` there) and the token above. `make live` runs `scripts/live.sh`:

1. Reads `.env.example` (`VTBX_ADDRS`, `VAULT_CACERT`, `VAULT_TOKEN_FILE`). Exits 2 if the token file is missing or empty.
2. Runs `doctor`, `clients` and `consumption count` on the `clients` export into `reports/live/`.
3. Runs `doctor --json` a second time and compares the two `data` blocks with `scripts/same-data.ts`.
   Only `skew_s` and `checks[].token.ttl_s` may differ.

Findings (exit 1) are data and the run continues; exit 2 from a step stops it. The script prints one
line per step with its exit code. Exit: 2 usage error, 1 data mismatch, else 0.

## vtbx serve

Local read-only HTTP API on `127.0.0.1:18860`, plus the built UI from `ui/.output/public` when it
exists (otherwise `GET /` says `UI not built: run make ui-build`). Targets come from the targets
file. Save is the only write: `POST /api/saved` stores a cached run under `reports/saved/<label>/`.
Routes, errors and Save rules: `docs/api.md`.

`make ui-dev` is for UI development only: it starts serve with `--dev-ui-port 18861`, which lets
the Nuxt dev server on 18861 proxy `/api` with the browser's own Host and Origin. Use `make serve`
otherwise.
