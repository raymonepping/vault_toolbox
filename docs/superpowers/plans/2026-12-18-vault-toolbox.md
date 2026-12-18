# vault_toolbox Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One read-only Vault toolbox (`vtbx`) with three instruments, `doctor`, `clients` and `consumption`, that all emit one JSON report contract.

**Architecture:** A small engine in `src/`: a Vault HTTP client, pure instrument functions that turn Vault answers or export files into a `Report`, renderers (human, Markdown, CSV) and a CLI. Instruments never print; the CLI renders and writes. The later UI reads the same `Report` JSON.

**Tech Stack:** Node 24+ running TypeScript by type stripping, `node:https`, `node:test`, `node:util` `parseArgs`; dev dependency `typescript` for `tsc --noEmit`.

**Spec:** `docs/design.md`

## Global Constraints

- Node `>=24`; `"type": "module"`; imports end in `.ts`; no enums, no namespaces, `import type` for types.
- No runtime dependencies; `typescript` is the only dev dependency.
- Never print a token, not even in an error message. Tokens come from `VAULT_TOKEN_FILE` (preferred) or `VAULT_TOKEN`.
- `VAULT_SKIP_VERIFY` set to anything truthy is a usage error (exit 2). `https` needs `VAULT_CACERT`; `http` only for `127.0.0.1`/`localhost`.
- Severities: `ok`, `info`, `warn`, `fail`. Exit codes: 0 no `fail`, 1 any `fail`, 2 usage or input error with nothing written.
- Reports: every list sorted; time only in `generated_at`; files written atomically.
- Commits: only when the user asks, only with `commit_gh --no-hook` (park `.git/hooks/pre-commit` first). Task "checkpoint" steps run the checks and do not commit.
- No em dashes in docs, comments or output text.

## Review Focus

- A token that lacks rights on some endpoints (403): that row says "forbidden (token lacks read on <path>)" as `warn`, the rest of the report still fills, exit 0. Test in Task 3.
- One node of three is down or hangs: its rows are `fail` with the reason, the other nodes still report, and the whole run ends within `timeoutMs * (retries + 1)` per request. Test in Tasks 2 and 3.
- A standby answers 307 to a request: not followed; a `warn` names the `Location` host. Test in Task 2.
- An old-schema export (`distinct_entities`, `non_entity_tokens`, no `mounts`, empty `namespace_path`): normalized, root shown as `root`. Test in Task 4.
- An invalid regex in the filter file, or an input file that is not JSON: exit 2, a message naming the file and the problem, no report files created. Test in Task 6.

---

### Task 1: Skeleton, report contract, project docs

**Files:**
- Delete: `index.js`
- Modify: `package.json`, `.gitignore`, `README.md`, `.claude/CLAUDE.md`
- Create: `tsconfig.json`, `Makefile`, `src/contract.ts`, `test/contract.test.ts`, `docs/STATE.md`

**Interfaces:**
- Produces:
  - `type Severity = 'ok' | 'info' | 'warn' | 'fail'`
  - `type Evidence = Record<string, string | number | boolean | null>`
  - `interface Finding { id: string; subject: string; title: string; severity: Severity; detail: string; evidence: Evidence; hint?: string }` (`subject` is a node address, a namespace or `cluster`)
  - `interface Report { tool: 'vault_toolbox'; version: string; instrument: 'doctor' | 'clients' | 'consumption'; target: Record<string, string>; generated_at: string; findings: Finding[]; data: unknown }`
  - `function makeReport(instrument, target, findings, data, now?: Date): Report` (sorts findings by `subject`, then `id`)
  - `function exitCode(report: Report): 0 | 1`
  - `const SEVERITY_ORDER: Record<Severity, number>` (`ok` 0, `info` 1, `warn` 2, `fail` 3)

- [ ] **Step 1: Write the failing tests** in `test/contract.test.ts`
  - `exitCode` is 1 when any finding is `fail`, 0 with only `ok`/`info`/`warn`, 0 with no findings.
  - `makeReport` sorts findings by `subject` then `id`, sets `tool: 'vault_toolbox'`, reads `version` from `package.json`, uses the injected `now` for `generated_at` as ISO 8601.
  - `JSON.stringify(makeReport(...))` twice with the same inputs and `now` is byte-identical.
- [ ] **Step 2: Run** `node --test test/` and see it fail (module not found).
- [ ] **Step 3: Implement** `src/contract.ts`.
- [ ] **Step 4: Project files**
  - `package.json`: `"name": "vault_toolbox"`, `"version": "0.1.0"`, `"type": "module"`, `"bin": { "vtbx": "src/cli.ts" }`, `"engines": { "node": ">=24" }`, scripts `test` (`node --test test/`), `typecheck` (`tsc --noEmit`); `npm install -D typescript`.
  - `tsconfig.json`: `strict`, `noEmit`, `module`/`moduleResolution` `nodenext`, `allowImportingTsExtensions`, `verbatimModuleSyntax`, `erasableSyntaxOnly`, `types: ["node"]` (add `@types/node` as the second dev dependency only if `tsc` needs it, and say so in `docs/STATE.md`).
  - `Makefile` (GNU Make 3.81): `help`, `test`, `typecheck`, `verify` (test + typecheck + `gitleaks dir . --no-banner` when gitleaks is installed), `doctor`, `clients`, `consumption` (thin wrappers that pass `ARGS=`), `live` (Task 8).
  - `.gitignore`: add `.secrets/`, `reports/`, `.build/`.
  - `.claude/CLAUDE.md`: replace the lab template with this project's facts (stack node, no containers, prefix `vtbx-` only for any future container, `make help`/`make verify`, the Global Constraints above, where things are). `README.md`: what it is and the three commands. `docs/STATE.md`: build log, one section per task.
- [ ] **Step 5: Run** `make verify`: tests pass, `tsc` clean.
- [ ] **Step 6: Checkpoint** (no commit).

### Task 2: Config and Vault client

**Files:**
- Create: `src/config.ts`, `src/vault/client.ts`, `test/config.test.ts`, `test/client.test.ts`, `test/helpers/fake-vault.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `interface Config { addrs: string[]; caCert?: string; token?: string; namespace?: string; timeoutMs: number; retries: number }`
  - `class UsageError extends Error {}`
  - `function loadConfig(env: NodeJS.ProcessEnv, flags: { addr?: string[]; namespace?: string; timeout?: string }): Config` (addresses from `--addr` repeated, else `VTBX_ADDRS` comma list, else `VAULT_ADDR`; defaults `timeoutMs` 5000, `retries` 2)
  - `interface VaultReply { status: number; json: unknown; location?: string }`
  - `class VaultClient { constructor(addr: string, cfg: Config); get(path: string, opts?: { auth?: boolean; query?: Record<string, string> }): Promise<VaultReply> }`
  - `class VaultUnreachable extends Error { addr: string; reason: string }`
  - Test helper: `startFakeVault(routes: Record<string, (req) => { status: number; body?: unknown; headers?: Record<string,string>; delayMs?: number }>): Promise<{ addr: string; calls: Array<{ path: string; token?: string; namespace?: string }>; close(): Promise<void> }>` on `http://127.0.0.1:<random>`.

- [ ] **Step 1: Write the failing tests**
  - `loadConfig`: `VAULT_SKIP_VERIFY=true` throws `UsageError`; an `https://` address without `VAULT_CACERT` throws; `http://10.0.0.5:8200` throws (`http` only for loopback); `VAULT_TOKEN_FILE` is read and trimmed; `--addr` twice gives two addresses; no address at all throws.
  - `VaultClient.get`: sends `X-Vault-Token` and `X-Vault-Namespace` (the fake records them); `auth: false` sends no token; a 307 returns `{ status: 307, location }` without a second request; a 502 then 200 returns 200 after one retry; a route that delays past `timeoutMs` (set to 200 in the test) throws `VaultUnreachable` after `retries + 1` attempts and within 1 s; a 404 is returned, not retried; the error message of any thrown error does not contain the token string.
- [ ] **Step 2: Run** `node --test test/config.test.ts test/client.test.ts`: fails.
- [ ] **Step 3: Implement** `src/config.ts` and `src/vault/client.ts` with `node:https` (`ca` from `caCert`) or `node:http` for loopback, `setTimeout` + `AbortController` per attempt, backoff 200 ms then 400 ms, retry on network error, 429 and 5xx except 501/503.
- [ ] **Step 4: Run** the tests: pass. `make verify`.
- [ ] **Step 5: Checkpoint.**

### Task 3: `doctor` instrument and the human renderer

**Files:**
- Create: `src/instruments/doctor.ts`, `src/render/human.ts`, `src/cli.ts`, `test/doctor.test.ts`, `test/cli.test.ts`

**Interfaces:**
- Consumes: `VaultClient`, `Config`, `VaultUnreachable`, `makeReport`, `Finding`.
- Produces:
  - `function healthMode(status: number): string` (200 active, 429 standby, 472 dr-secondary, 473 perf-standby, 474 standby-ha-unhealthy, 501 not-initialized, 503 sealed, 530 removed, else `unknown`)
  - `async function runDoctor(clients: VaultClient[], opts: { now?: Date }): Promise<Report>`; `data` = `{ nodes: Array<{ addr, mode, version, enterprise, sealed, initialized, seal_type, cluster_name, skew_s }>, token?: { ttl_s, renewable, policies }, mounts?: number, auths?: number }`
  - `function renderHuman(report: Report, opts: { color: boolean }): string`
  - `async function main(argv: string[], env: NodeJS.ProcessEnv, io: { stdout(s: string): void; stderr(s: string): void; now?: () => Date }): Promise<number>` (subcommands `doctor | clients | consumption`, flags `--addr` (repeatable), `--namespace`, `--json`, `--out <dir>`, `--no-color`, `--timeout`)

- [ ] **Step 1: Write the failing tests** with `startFakeVault`
  - Per node, from `sys/health?standbyok=true&perfstandbyok=true&sealedcode=503&uninitcode=501` (unauthenticated): `reachable` `ok`; `mode` `ok` for active/standby/perf-standby, `warn` for dr-secondary, `fail` for sealed, not-initialized, removed; `version` `info` with `+ent` shown as Enterprise.
  - Clock skew: `server_time_utc` 30 s off the injected `now` is `warn`, 600 s is `fail`, 2 s is `ok`.
  - Licence (`sys/license/status`, Enterprise only): `expiry` under 30 days `warn`, past `fail`, 403 `warn` "forbidden (token lacks read on sys/license/status)".
  - Seal (`sys/seal-status`, unauthenticated): type shown; Shamir shows `t/n`.
  - Cluster checks group nodes by `cluster_name`: within one cluster two active nodes `fail` ("split brain"), zero active `fail`, versions differ `warn`; two separate clusters with one active node each are both `ok`.
  - Token (`auth/token/lookup-self`): TTL under 24 h `warn`, 0 (non-expiring) `info`, policies listed; 403 `fail` "token rejected".
  - `sys/mounts` and `sys/auth` counts as `info`; 403 `warn`.
  - A node that times out: its findings are one `fail` "unreachable: <reason>"; the other node's findings are present.
  - `cli.test.ts`: `main(['doctor','--json'], env, io)` prints a JSON `Report` and returns 1 when a node is sealed; `main(['nope'])` returns 2 and prints usage to stderr; the token never appears in stdout or stderr.
- [ ] **Step 2: Run**: fails.
- [ ] **Step 3: Implement** `runDoctor` (nodes in parallel with `Promise.allSettled`), `renderHuman` (one line per finding: `✓`/`·`/`!`/`✗`, subject, title, detail; a hint line under `warn`/`fail`; a summary line with counts), and `main` in `src/cli.ts` with a `#!/usr/bin/env node` shebang.
- [ ] **Step 4: Run**: pass. `make verify`.
- [ ] **Step 5: Checkpoint.**

### Task 4: Activity normalization, filters, `consumption count`

**Files:**
- Create: `src/activity/normalize.ts`, `src/activity/filter.ts`, `src/instruments/consumption.ts`, `test/fixtures/activity-2025.json`, `test/fixtures/activity-2026.json`, `test/fixtures/activity-old-schema.json`, `test/fixtures/filter.json`, `test/consumption-count.test.ts`

**Interfaces:**
- Consumes: `makeReport`, `Finding`.
- Produces:
  - `interface Counts { clients: number; entity_clients: number; non_entity_clients: number; acme_clients: number; secret_syncs: number }`
  - `interface ActivityDoc { start_time: string; end_time: string; total: Counts; by_namespace: Array<{ namespace: string; counts: Counts; mounts: Array<{ mount_path: string; mount_type: string; counts: Counts }> }>; months: Array<{ timestamp: string; clients: number; new_clients: number }> }`
  - `function normalizeActivity(raw: unknown, source: string): ActivityDoc` (accepts the API answer `{ data: {...} }` or a bare export; `distinct_entities` → `entity_clients`, `non_entity_tokens` → `non_entity_clients`; empty `namespace_path` → `root`; missing `mounts` → `[]`; throws `InputError` naming `source` when `by_namespace` is missing)
  - `class InputError extends Error {}`
  - `interface Filter { exclude: RegExp[]; nonProduction: RegExp[] }`; `function loadFilter(path: string): Filter` (file shape as vcc's `filter/exclude.json`: `exclude_namespaces`, `non_production_namespaces`; an invalid regex throws `InputError` naming the pattern)
  - `function countClients(doc: ActivityDoc, opts: { filter?: Filter; entitlement?: number; top: number }): Report` with `data` = `{ totals: { reported: Counts; summed_namespaces: Counts; summed_mounts: Counts }, namespaces: Row[], mounts: MountRow[], reconciliation: Array<{ namespace, namespace_clients, mounts_clients_sum, delta, mounts }>, months: ActivityDoc['months'], entitlement?: { limit: number; value: number; status: 'under' | 'exact' | 'over'; by: number } }`

- [ ] **Step 1: Fixtures**: synthetic and fictional (namespaces `root`, `payments/`, `payments/eu/`, `sandbox/alice/`, `deleted-ns-7/`, `dev/`); 2025 and 2026 differ so the diff in Task 5 has movers up and down; one namespace whose mounts sum to 2 more than its own count; the old-schema file uses `distinct_entities`/`non_entity_tokens`, no `mounts`, an empty `namespace_path`.
- [ ] **Step 2: Write the failing tests**
  - Old schema normalizes: `root` present, entity and non-entity counts carried over, `mounts` empty.
  - Excluded namespaces (`^sandbox/`, `^deleted`, `^dev/`) are absent from `namespaces` and from `summed_namespaces`; `non_production` flags stay on the rows that remain.
  - `reconciliation` lists only the namespace with delta 2.
  - Reported total differs from the summed total: one `warn` finding with both numbers.
  - Entitlement 500 with 480 clients: `status: 'under', by: 20`, finding `ok`; with 520: `over`, `by: 20`, finding `fail`.
  - `namespaces` sorted by `clients` descending, ties by name; `top` limits only the human and Markdown views, never `data`.
  - A filter file with pattern `"(["` throws `InputError` containing `(["`.
- [ ] **Step 3: Run**: fails. **Step 4: Implement.** **Step 5: Run**: pass; `make verify`. **Step 6: Checkpoint.**

### Task 5: `consumption diff` and `consumption namespaces`

**Files:**
- Modify: `src/instruments/consumption.ts`
- Create: `test/consumption-diff.test.ts`

**Interfaces:**
- Consumes: `ActivityDoc`, `Filter`, `makeReport`.
- Produces:
  - `function diffClients(oldDoc: ActivityDoc, newDoc: ActivityDoc, opts: { filter?: Filter; top: number }): Report` with `data` = `{ summary: { old_clients, new_clients, delta, pct_change: number | null }, namespaces: Array<{ namespace, old_clients, new_clients, delta_clients, old_mounts, new_mounts, delta_mounts, non_production }>, top_up: string[], top_down: string[], non_production_movers: string[] }`
  - `function namespacePrefixes(doc: ActivityDoc, opts: { suggestThresholdPct: number }): Report` with `data` = `{ prefixes: Array<{ prefix, namespaces_count, clients_sum, share_of_total }>, suggested_excludes: string[] }` (prefix = first path segment plus `/`; `root` stays `root`; anything starting `deleted` collapses to `deleted`)

- [ ] **Step 1: Write the failing tests**
  - A namespace only in the new file has `old_clients: 0`; only in the old file has `new_clients: 0`.
  - `pct_change` is `null` when the old total is 0, otherwise rounded to 2 decimals.
  - `top_up` and `top_down` hold at most `top` names, ordered by absolute change.
  - Prefix rollup on the 2026 fixture: `deleted-ns-7/` counts under `deleted`; shares sum to 1 within 0.0001; prefixes at or under the threshold that match no existing exclude become `suggested_excludes` as `^<prefix>` patterns, sorted.
- [ ] **Step 2: Run**: fails. **Step 3: Implement.** **Step 4: Run**: pass; `make verify`. **Step 5: Checkpoint.**

### Task 6: Markdown, CSV, atomic writes, `consumption` CLI

**Files:**
- Create: `src/render/markdown.ts`, `src/render/csv.ts`, `src/io/write.ts`, `test/render.test.ts`, `test/cli-consumption.test.ts`
- Modify: `src/cli.ts`

**Interfaces:**
- Consumes: `Report`, `countClients`, `diffClients`, `namespacePrefixes`, `normalizeActivity`, `loadFilter`, `InputError`, `UsageError`.
- Produces:
  - `function toMarkdown(report: Report, opts: { top: number }): string`
  - `function toCsv(rows: Array<Record<string, string | number | boolean | null>>, opts: { locale: 'en' | 'eu' }): string` (`en`: `,` and `.`; `eu`: `;` and decimal comma, as vcc; quote fields with the delimiter, quotes or newlines; header from the first row's keys in insertion order)
  - `async function writeReport(dir: string, base: string, report: Report, opts: { markdown: boolean; csv: Record<string, Array<Record<string, unknown>>>; locale: 'en' | 'eu' }): Promise<string[]>` (writes `<base>.json`, optional `<base>.md` and `<base>-<name>.csv`; each through a temp file plus `rename`; returns the paths, sorted)
  - CLI: `vtbx consumption count --file <f> [--filter <f>] [--entitlement <n>] [--top <n>] [--out <dir>] [--csv-locale en|eu] [--json]`, `vtbx consumption diff --old <f> --new <f> ...`, `vtbx consumption namespaces --file <f> [--suggest-threshold <pct>]`

- [ ] **Step 1: Write the failing tests**
  - `toCsv` with `eu` turns `0.25` into `0,25` and uses `;`; a field containing `;` is quoted.
  - Running `count` twice on the same fixture into two directories gives byte-identical `.json` (clock injected through `io.now`), `.md` and `.csv` files.
  - `count --file not-json.txt` returns 2, prints the file name and "not JSON", and the `--out` directory stays empty; the same for a filter with an invalid regex.
  - `count --file activity-2026.json --entitlement 500 --json` returns 1 when over the entitlement.
- [ ] **Step 2: Run**: fails. **Step 3: Implement.** **Step 4: Run**: pass; `make verify`. **Step 5: Checkpoint.**

### Task 7: `clients` instrument (live activity)

**Files:**
- Create: `src/instruments/clients.ts`, `test/clients.test.ts`
- Modify: `src/cli.ts`

**Interfaces:**
- Consumes: `VaultClient`, `normalizeActivity`, `countClients`, `makeReport`.
- Produces:
  - `async function runClients(client: VaultClient, opts: { start: string; end: string; filter?: Filter; entitlement?: number; top: number; now?: Date }): Promise<{ report: Report; export: ActivityDoc }>`
  - CLI: `vtbx clients [--start <iso>] [--end <iso>] [--out <dir>] ...` (default window: the last 12 full months before `now`); with `--out` it writes `activity-<start>_<end>.json` (the normalized export, reusable by `consumption count/diff`) next to the report.

- [ ] **Step 1: Write the failing tests** with `startFakeVault`
  - `sys/internal/counters/config` with `enabled: "default-disabled"` or `"disable"`: a `warn` "activity log is off; counts stay 0"; `enabled: "default-enabled"`/`"enable"`: `ok`, retention months shown.
  - `sys/internal/counters/activity?start_time=...&end_time=...` answers `{ data: {...} }`: the report equals `countClients` on the same data plus the config finding; the export round-trips through `normalizeActivity`.
  - 403 on the activity path: `fail` "token lacks read on sys/internal/counters/activity", exit 1, no export written.
  - An empty window (`data: null` or `by_namespace: []`): `info` "no activity in this window", not an error.
- [ ] **Step 2: Run**: fails. **Step 3: Implement.** **Step 4: Run**: pass; `make verify`. **Step 5: Checkpoint.**

### Task 8: Reader policy, live proof against key_rotation, docs

**Files:**
- Create: `policy/vault-toolbox-reader.hcl`, `docs/usage.md`, `.env.example`
- Modify: `Makefile` (`live`), `README.md`, `docs/STATE.md`, `CHANGELOG.md` (create)

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Policy**: `read` on `sys/license/status`, `sys/mounts`, `sys/auth`, `sys/internal/counters/activity`, `sys/internal/counters/config`, `auth/token/lookup-self`; nothing else. Health, seal-status and leader are unauthenticated.
- [ ] **Step 2: `.env.example`**: `VTBX_ADDRS=https://localhost:18701,https://localhost:18700`, `VAULT_CACERT=../key_rotation/vault-tls/ca-chain.pem`, `VAULT_TOKEN_FILE=.secrets/reader-token`. `make live` runs `doctor`, `clients` and `consumption count` on the `clients` export into `reports/live/`, then `doctor` a second time and compares the two `data` blocks (only `skew_s` and `token.ttl_s` may differ).
- [ ] **Step 3: Hand-off to the user**: key_rotation must be up (`make up` there). The user mints the reader token with the policy (commands in `docs/usage.md`: `vault policy write vault-toolbox-reader policy/vault-toolbox-reader.hcl`, then `vault token create -policy=vault-toolbox-reader -ttl=24h -field=token > .secrets/reader-token`). No root token from the agent.
- [ ] **Step 4: Run** `make live`. Expected: doctor shows vault-1 active Enterprise, vault-s active Community (a separate cluster: the cluster check groups by `cluster_name`), licence expiry, skew within 5 s; `clients` returns a report (counts may be small); exit code matches the findings. Record real output in `docs/STATE.md`. Any wrong or missing finding goes back into the owning task as a failing test first.
- [ ] **Step 5: Docs**: `README.md` (what, install with `npm install`, the three commands, exit codes), `docs/usage.md` (flags, examples, the policy), `CHANGELOG.md` 0.1.0.
- [ ] **Step 6: Run** `make verify` and `make live`; checkpoint. Offer the user `commit_gh --no-hook` (local repo, no GitHub yet).
