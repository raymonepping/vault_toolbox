# vault_toolbox

A toolbox for HashiCorp Vault that answers three questions: is the cluster healthy, who are the clients,
and how did consumption change. One CLI, `vtbx`, three instruments that all emit the same JSON report
(`src/contract.ts`):

- `doctor`: cluster health, per node and per cluster.
- `clients`: Vault's own client counts for a time window.
- `consumption`: analyse an activity export (`count`, `diff`, `namespaces`).

Around them: `add`, `reader` and `check` take a running Vault from unknown to numbers, and `vtbx serve`
puts a local read-only API and a browser UI on top.

Everything reads, except `vtbx reader`, which writes exactly three things to Vault to mint a read-only
token (see below). Tokens are never printed. TLS is always verified.

Node 24+, TypeScript by type stripping, no runtime dependencies.

## Install

```sh
alias vtbx="node $PWD/src/cli.ts"    # the examples below write vtbx; nothing to install for the CLI
npm install                          # only to run make verify or the UI: dev tools (typescript, @types/node)
```

## From zero to numbers

```sh
vtbx add lab --addr https://vault.example:8200 --ca ca.pem   # checks it answers, saves the target
VAULT_TOKEN=<admin token> vtbx reader lab                     # mints a 24h read-only token into .secrets/lab-reader-token
vtbx check lab                                                # health, this month, the 12 months before: reports/lab/
```

- `add` needs no token. List all saved Vaults with `vtbx targets`.
- `reader` without `VAULT_TOKEN` prints the commands for whoever holds an admin token, and writes nothing.
- No Node on the admin side: `VAULT_TOKEN=<admin token> scripts/mint-reader.sh --addr URL --ca FILE --out .secrets/lab-reader-token`
  mints the same token with the `vault` CLI only.
- No Vault at hand? [vault_disposable](https://github.com/raymonepping/vault_disposable) is a one-node Vault
  Enterprise with a seed script for synthetic clients: `docs/usage.md`, "Example: vault_disposable".
- A customer sends the numbers: `docs/customer.md` is the page to give them.
- Saved targets live in `config/targets.json`, which is local only (git-ignored). `config/targets.example.json` shows the format.

## One instrument at a time

```sh
vtbx doctor --target lab
vtbx clients --target lab --start 2026-12-01 --end 2026-12-31 --entitlement 1000 --out reports/lab-dec
vtbx consumption count --file activity.json
vtbx consumption diff --old 2025.json --new 2026.json
vtbx consumption namespaces --file activity.json
```

Without a saved target, pass `--addr` (repeatable), `VAULT_CACERT` and `VAULT_TOKEN_FILE`. `consumption` needs no
Vault at all: it reads exports, including ones a customer sends you. `--json` prints the report, `--out DIR` writes
JSON, Markdown and CSV. `make doctor|clients|consumption ARGS="..."` does the same.

## UI

```sh
make ui-install   # once
make ui-build
make serve        # http://127.0.0.1:18860, prints the sign-in key file path
make open         # macOS: copies the key, opens the login page
```

Four screens: Health (doctor on a saved target), Clients (counts for a window, optional entitlement),
Consumption (drop exports, and for `count` optionally the licence utilization bundle, run `count`, `diff` or `namespaces`; files stay in memory) and Saved.
Every result downloads as JSON, Markdown or CSV; Save keeps a run under `reports/saved/<label>/`.
Sign in with the key in `.secrets/serve-token` (created on first start, mode 600). Adding a Vault and minting
its token are CLI steps: run `vtbx add` and `vtbx reader`, then restart `make serve`.

## Prove it

- `make verify`: unit tests, typecheck and gitleaks.
- `make ui-test`: UI typecheck, build, Playwright and an axe scan against fake labs on port 18862.
- `make e2e LICENSE_ENV=path/to/.env`: starts a throwaway one-node Vault Enterprise (`vtbx-vault`, port 18870),
  runs add, reader, a login, check, the script mint and two refusals, then removes it. `KEEP=1` keeps the Vault.
- `make help` lists every target.

## Exit codes

- 0: no `fail` finding.
- 1: at least one `fail` finding (or a `reader` write that failed halfway).
- 2: usage or input error, nothing written.
- 3: unexpected error (message on stderr, no stack).

## Docs

- `docs/usage.md`: every command and flag, the reader policy and token, `vtbx serve`, the test Vault, the vault_disposable example.
- `docs/api.md`: the `vtbx serve` HTTP API.
- `docs/design.md`: intent, decisions and the report contract.
- `ui/DESIGN.md`: the UI design system.
- `docs/STATE.md`: build log and live runs. `CHANGELOG.md`: releases.
