# vault_toolbox

A read-only toolbox for HashiCorp Vault. One CLI, `vtbx`, three instruments that
all emit the same JSON report (`src/contract.ts`):

- `doctor`: cluster health, per node.
- `clients`: client counts for a time window.
- `consumption`: analyse an activity export (`count`, `diff`, `namespaces`).

`vtbx serve` is the front door to all three: a local read-only API with a browser UI on top.

Node 24+, TypeScript by type stripping, no runtime dependencies.

## Install

```sh
npm install
```

## Run

```sh
make doctor ARGS="--addr https://localhost:18701"
make clients ARGS="--out reports"
make consumption ARGS="count --file activity.json"
```

## UI

```sh
make ui-install   # once
make ui-build
make serve        # prints the sign-in key file path
make open         # macOS: copies the key, opens the login page
```

`make serve` runs `vtbx serve`: a read-only API on `127.0.0.1:18860` that also serves the built UI.
Four screens:

- Health: run `doctor` against a lab target from `config/targets.json`.
- Clients: client counts for a window, with an optional entitlement.
- Consumption: drop activity exports and run `count`, `diff` or `namespaces`. Exports stay in memory.
- Saved: reports you saved, read-only.

Every result has downloads; Save writes the run's report files to `reports/saved/<label>/`.
Sign in with the key in `.secrets/serve-token` (created on first start, mode 600); the UI keeps the session in this origin's localStorage and sends it as a header, never a cookie.
Other local accounts cannot read a mode-600 key, root can: see `docs/usage.md`, vtbx serve.

`make help` lists targets. `make verify` runs tests, typecheck and gitleaks.

## Exit codes

- 0: no `fail` finding.
- 1: at least one `fail` finding.
- 2: usage or input error, nothing written.
- 3: unexpected error (message on stderr, no stack).

Flags, the reader policy, `vtbx serve` and the live proof: `docs/usage.md`. API: `docs/api.md`. UI design: `ui/DESIGN.md`.
Design: `docs/design.md`. Build log: `docs/STATE.md`.
