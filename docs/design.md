# vault_toolbox: design

One toolbox for the Vault questions three older tools answered separately:
is the cluster healthy (vault_doctor), who are the clients (vault_audit), and
what did consumption look like and how did it change (vault_consumption_checker).
Approved 2026-12-18.

## Intent

- One engine, three instruments: `doctor`, `clients`, `consumption`.
- Every instrument returns the same JSON report, so the CLI now and a UI later
  are thin layers over one contract.
- Robust and repeatable: read-only, TLS verified, bounded in time, the same
  input gives byte-identical reports.

## Goals

- `doctor`: every node of a cluster, not one address. Per node: reachability,
  health mode (from the `sys/health` status code), initialized, sealed, seal
  type, version and edition, licence state and expiry, clock skew against the
  host, TLS certificate expiry, seal backend health. Cluster: exactly one active
  node, one version across nodes, the token's own TTL and policies, mount and
  auth-method counts, replication state, raft autopilot health, audit devices.
  Plain-English hints.
- `clients`: Vault's own activity counters (`sys/internal/counters/activity`,
  `sys/internal/counters/config`), the way Vault counts billable clients. No
  walking of token accessors.
- `consumption`: what vault_consumption_checker does, on an export file or on
  the live fetch: per-namespace and per-mount counts, reported vs summed totals,
  reconciliation, months, entitlement, prefix rollup, year-over-year diff with
  top movers and non-production movers, exclude filters.
- Outputs: JSON (source of truth), Markdown, CSV. The consumption Markdown is a
  report to hand back with the export; doctor and clients Markdown is lab output.

## Non-goals (now)

- Word export. Unseal or any write to Vault beyond `vtbx reader`'s three (see "Changes since approval").
- Server configuration checks Vault does not expose to a reader token (for
  example `user_lockout`).

## Anti-goals

- Printing a token, ever, including in errors.
- Skipping TLS verification (`VAULT_SKIP_VERIFY` is refused, not honoured).
- A report that looks complete when a node or endpoint did not answer.

## Constraints

- Node 24 or newer, TypeScript run by Node's type stripping (no build step):
  no enums, no namespaces, `import type`, `.ts` extensions in imports.
- No runtime dependencies. Dev dependency: `typescript` (typecheck only).
- Least privilege: `policy/vault-toolbox-reader.hcl`; an admin mints the token (`vtbx reader` or by hand).
- Lab conventions: prefix `vtbx-`, `make` targets, `.secrets/` and `.env` never
  committed, commit only with `commit_gh` when asked, no em dashes.

## Approaches considered

- Node/TypeScript (chosen): shares a codebase with the later Nuxt UI, built-in
  `fetch`, `https`, `node:test`, `parseArgs`; the user's default language.
- Go (vault_doctor's language): single binary, but a second language next to a
  Nuxt UI, and the binary advantage fades once a UI serves the reports.
- Bash (vault_audit, vcc): cannot be made robust at this size.

## Decisions

- HTTP through `node:https` with the CA from `VAULT_CACERT`; plain `http` only
  for loopback addresses (tests). Redirects are never followed: a 307 from a
  standby becomes a finding naming the host in its Location header.
- Timeouts with `setTimeout` + `AbortController` (not `AbortSignal.timeout`,
  which hung in another lab). Reads retry on network errors, 429 and 5xx other
  than 501/503 (health codes), up to 2 retries with backoff.
- Severities `ok`, `info`, `warn`, `fail`. Exit code 0 without `fail`, 1 with
  any `fail`, 2 for usage or input errors (nothing written).
- Reports are written atomically (temp file + rename). Report bodies sort every
  list; the timestamp lives only in `generated_at`.

## Report contract

One JSON `Report` (`src/contract.ts`); the CLI and the `vtbx serve` API return the same thing.

- `kind` names the shape of `data`: `doctor`, `clients`, `consumption.count`, `consumption.diff`,
  `consumption.namespaces`. `instrument` is its first part. Renderers and clients switch on `kind`.
- Finding `id` is `<instrument>.<check>`, check in snake_case (`doctor.cluster_active`,
  `clients.activity_log`, `consumption.total`). No hyphens.
- Finding `subject` is exactly one of: a node address (`https://host:port`), `cluster:<cluster_name>`,
  or `report` (the whole report; per-namespace findings carry the namespace in `evidence`).
- `doctor` data: `nodes`, and `checks`: one entry per cluster that accepted the token, with `from`
  (the node address that answered), `cluster`, `token`, `license`, `mounts`, `auths`, `autopilot`, `audit_devices`.
- `consumption.count` data: `period` (the export's start and end), `filter` (the exclude and non-production
  patterns, only when a filter was given), `totals`, `namespaces`, `mounts`, `reconciliation`, `months`,
  `entitlement`. `consumption.namespaces` data: `period`, `prefixes`, `suggested_excludes`.
- Findings sort by subject, id, detail. Time appears only in `generated_at`.

## Test target

key_rotation (Vault Enterprise 2.0.4, vault-1 on https://localhost:18701,
vault-s Community on https://localhost:18700, CA `../key_rotation/vault-tls/ca-chain.pem`).
Unit tests use synthetic, fictional fixtures and fake Vault servers.

## Changes since approval

- 0.2.0: `vtbx serve`, a read-only local API, and the UI on top (`docs/api.md`, `ui/DESIGN.md`).
- 0.3.0: serve sign-in with a key file and a session header, never a cookie.
- 0.4.0: onboarding. `add` saves a target, `reader` mints its token, `check` runs everything once
  (`docs/superpowers/specs/2026-12-24-vtbx-onboard-design.md`). `reader` is the one command that writes to Vault,
  and only the policy `vault-toolbox-reader`, the token role of that name and one mint through it. It is a separate
  `VaultWriter` type, so the instruments stay read-only by type.
