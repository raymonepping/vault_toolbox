# vault_toolbox

A read-only toolbox for HashiCorp Vault. One CLI, `vtbx`, three instruments that
all emit the same JSON report (`src/contract.ts`):

- `doctor`: cluster health, per node.
- `clients`: client counts for a time window.
- `consumption`: analyse an activity export (`count`, `diff`, `namespaces`).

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

`make help` lists targets. `make verify` runs tests, typecheck and gitleaks.

## Exit codes

- 0: no `fail` finding.
- 1: at least one `fail` finding.
- 2: usage or input error, nothing written.
- 3: unexpected error (message on stderr, no stack).

Flags, the reader policy and the live proof: `docs/usage.md`.
Design: `docs/design.md`. Build log: `docs/STATE.md`.
