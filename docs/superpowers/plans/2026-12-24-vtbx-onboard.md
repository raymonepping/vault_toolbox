# vtbx onboarding (0.4.0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Three commands take a running Vault from unknown to health plus client numbers: `vtbx add`,
`vtbx reader` and `vtbx check`. A disposable Vault Enterprise and `make e2e` prove them, and
`scripts/mint-reader.sh` comes after as the vault-CLI-only mint.

**Architecture:**
- Targets: `config/targets.json` becomes shared by the CLI and `serve`, and gains an optional
  `primary` address.
- Writer: a `VaultWriter` subclass of `VaultClient` adds PUT/POST. Only the `reader` command
  creates one, so the instruments stay read-only by type.
- `check`: composes the existing app-layer runners (`runDoctorCommand`, `runClientsCommand`,
  `runConsumptionCount` in `src/app/run.ts`).

**Tech Stack:**
- Node 24+ TypeScript by type stripping, zero runtime deps, `node:test`.
- Bash scripts.
- Podman: one container, `vtbx-vault`.

**Spec:** `docs/superpowers/specs/2026-12-24-vtbx-onboard-design.md`

## Global Constraints

- VERSION 0.4.0 (`package.json`; `src/contract.ts` reads it).
- No runtime dependencies. Imports end in `.ts`, `import type` for types, no enums or namespaces.
- Exit codes:
  - 0: no `fail`;
  - 1: any `fail`;
  - 2: a usage or input error, with nothing written;
  - 3: an unexpected error.
- A token is never printed, logged, put in a report, an error or a URL. Only paths are shown.
- Only `reader` writes to Vault. It writes exactly three things:
  - the policy `vault-toolbox-reader`;
  - the role `vault-toolbox-reader`;
  - the mint through `auth/token/create/vault-toolbox-reader`.
- Role payload:
  - `allowed_policies=vault-toolbox-reader`
  - `orphan=true`
  - `renewable=false`
  - `token_explicit_max_ttl=<ttl>`
  - `token_no_default_policy=true`
- Mint payload: `ttl=<ttl>`.
- `--ttl`: `<n>h` or `<n>m`, from 10m to 768h, default 24h.
- The admin token comes from `$VAULT_TOKEN` only. `VAULT_TOKEN_FILE` stays the reader's.
- Default token file: `.secrets/<id>-reader-token`, mode 600. `.secrets/` is created with mode 700.
- `check` reports go to `reports/<id>/`, with `this-month/` and `last-12-months/`.
- The test Vault:
  - container `vtbx-vault`, `127.0.0.1:18870`;
  - image `hashicorp/vault-enterprise:2.2.2-ent`, arm64;
  - started with `vault server -dev -dev-tls -dev-listen-address=0.0.0.0:8200`;
  - dev root in `.secrets/test-vault-root` (0600);
  - CA at `.build/test-vault/ca.pem`;
  - licence `VAULT_LICENSE` from `.env`, never echoed.
- No em dashes in docs, comments or output.
- Never open the real `.secrets/` or `.env` with tools. Scripts may read them in a subshell and
  never print them.

## Review Focus

1. `add` with `http://` on a non-loopback host, or `https://` without `--ca`: exit 2 with the
   existing config message, nothing written (Task 1).
2. A hand-edited `config/targets.json` that is invalid: `add` exits 2 with the `loadTargets`
   error and never overwrites the file (Task 1).
3. A `$VAULT_TOKEN` pasted with a trailing newline or a space inside: a usage error, exit 2, not
   a header injection or a failed write halfway (Task 2).
4. The token file path is an existing symlink: `reader` replaces the link with a new mode-600
   file through rename and never writes through it (Task 2).
5. `check` on a target whose `primary` is down: the doctor findings say so, the clients steps are
   reported, the exit is 1 (not 3), and the summary still prints (Task 3).

---

### Task 1: Targets: `add`, `targets`, `--target`

**Files:**
- Modify:
  - `src/api/targets.ts`: `primary?: string` in `Target` and its validation, plus `saveTargets`.
  - `src/cli.ts`: the `add` and `targets` commands, and `--target` on `doctor` and `clients`;
    `--targets` on all three.
  - `package.json`: version 0.4.0.
- Create:
  - `src/app/onboard.ts`
  - `test/onboard-add.test.ts`
- Docs: `docs/usage.md` gets an "Add a Vault" section (add, targets, `--target`). README quick
  start. CHANGELOG 0.4.0 entry (started here, finished in Task 5).

**Interfaces:**
- Produces:
  - `Target` gains `primary?: string`.
  - `saveTargets(path: string, root: string, targets: Target[]): void`: atomic (temp file plus
    rename), sorted by id, the same JSON shape as `config/targets.json` today.
  - `addTarget(o: { id: string; addrs: string[]; ca?: string; primary?: string; label?: string;
    tokenFile?: string; targetsPath: string; root: string; env: NodeJS.ProcessEnv }):
    Promise<{ lines: string[]; target: Target; updated: boolean }>`
  - `targetLines(targets: Target[], root: string): string[]`
  - `targetEnv(t: Target, root: string): NodeJS.ProcessEnv`: returns `VTBX_ADDRS`,
    `VAULT_CACERT` and `VAULT_TOKEN_FILE` (the latter only when the file is present). It feeds the
    existing `loadConfig` path, so all TLS and loopback rules apply unchanged.
  - `healthOf(addr: string, cfg: Config): Promise<{ ok: boolean; mode: string; version: string |
    null; dr: boolean; perf: boolean; cluster: string | null }>`: unauthenticated `sys/health`,
    the same query as `doctor`. Task 2 uses it again.

- [ ] **Step 1: Write the failing tests in `test/onboard-add.test.ts`.** Use `startFakeVault`
  for the nodes and a temp root with a temp targets file.
  - `add: none reachable exits 2 and writes nothing`: the targets file content is unchanged.
  - `add: one reachable, one not: saved, a warn line for the dead one`: the lines have
    `unreachable` for the dead address.
  - `add: one candidate cluster sets primary to its active node`.
  - `add: two candidate clusters without --primary exit 2 listing both`, a seal Vault next to the
    primary, each `active` with a different `cluster_name`.
  - `add: --primary picks one`.
  - `add: a DR or perf secondary is never a primary candidate`, using health bodies with
    `replication_dr_mode: 'secondary'` and `replication_performance_mode: 'secondary'`.
  - `add: re-adding an id says updated and replaces it; others keep their order`.
  - `add: bad id, http on a non-loopback host, https without --ca, unreadable --ca: exit 2`
    (Review Focus 1).
  - `add: an invalid targets file is refused and left byte-identical` (Review Focus 2).
  - `add: --ca inside the root is stored relative, outside absolute; the default token file is
    .secrets/<id>-reader-token`.
  - `targets: one line per target with present/missing and open`. Use a temp token file with
    mode 644, then 600.
  - `doctor --target fills addrs, CA, token; --target with --addr or VTBX_ADDRS is a usage
    error`.
- [ ] **Step 2: Run** `node --test test/onboard-add.test.ts`. Expected: FAIL, because the module
  is missing.
- [ ] **Step 3: Implement** the interfaces above. `loadTargets` must accept a missing file as an
  empty list for `add` only: create the file. `serve` keeps today's error on a missing file.
- [ ] **Step 4: Run** `make verify`. Expected: all pass, tsc clean, gitleaks no leaks.
- [ ] **Step 5:** No commit. The controller commits at the end through `commit_gh`.

### Task 2: `VaultWriter` and `vtbx reader`

**Files:**
- Modify:
  - `src/vault/client.ts`: generalise the private `once()` to take a method and a JSON body. `get`
    is unchanged.
  - `test/helpers/fake-vault.ts`: `FakeCall` gains `method: string` and `body?: string`, read in
    full.
  - `src/cli.ts`: the `reader` command.
- Create:
  - `src/vault/writer.ts`
  - `src/app/reader.ts`
  - `test/reader.test.ts`

**Interfaces:**
- Consumes: `Target`, `loadTargets`, `healthOf` and `targetEnv` from Task 1.
- Produces:
  - `class VaultWriter extends VaultClient`, with:
    - `put(path: string, body: object): Promise<VaultReply>`
    - `post(path: string, body: object): Promise<VaultReply>`

    A timed-out write is never sent again (`retryTimeout: false`).
  - `parseTtl(v: string): string`: returns a normalised `'24h'` or `'90m'`. Otherwise a
    `UsageError`, outside 10m to 768h.
  - `readerCommands(t: Target, ttl: string): string[]`: the `--print` text. In Task 2 it holds the
    raw `vault` CLI commands; Task 5 prepends the `scripts/mint-reader.sh` line.
  - `runReader(o: { target: Target; root: string; env: NodeJS.ProcessEnv; ttl: string; print:
    boolean }): Promise<{ exit: 0 | 1 | 2; lines: string[] }>`

- [ ] **Step 1: Write the failing tests in `test/reader.test.ts`,** against the fake Vault with
  write routes.
  - `reader: no VAULT_TOKEN prints the commands, exit 0, no call made, no file`.
  - `reader: --print with a token makes no call`.
  - `reader: preflight asks sys/capabilities-self once for the three paths; one missing exits 2
    naming path and capability, then the commands; no write call`. The answer is read under
    `data`.
  - `reader: happy path writes policy, role, mint in that order with the exact payloads`:
    - the policy body is the content of `policy/vault-toolbox-reader.hcl`;
    - the role body is `{allowed_policies:'vault-toolbox-reader', orphan:true, renewable:false,
      token_explicit_max_ttl:'24h', token_no_default_policy:true}`;
    - the mint body is `{ttl:'24h'}`.
  - `reader: the token file is mode 600, .secrets is created 700, stdout and stderr never contain
    the minted token`. The fake mints `s.FAKE-reader-token-not-real`; assert it is not in the
    output.
  - `reader: the output shows the TTL from the mint response`. The fake answers
    `lease_duration: 3600`, so the output says `1h`.
  - `reader: primary not active, or a DR or perf secondary: exit 2, no write`.
  - `reader: role write fails after the policy write: exit 1 naming done and failed steps`.
  - `reader: VAULT_TOKEN with a newline or space is a usage error before any call` (Review Focus
    3).
  - `reader: an existing symlink at the token path is replaced by a regular 600 file; the link
    target is untouched` (Review Focus 4).
  - `parseTtl: 24h, 90m ok; 5m, 769h, 1d, '' refused`.
- [ ] **Step 2: Run** `node --test test/reader.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The token goes into the existing `Config.token` check, so whitespace is refused.
  - Write the token with `openSync(tmp, 'wx', 0o600)`, then `renameSync`.
  - Never put the token in an error message.
- [ ] **Step 4: Run** `make verify`. Expected: all pass.
- [ ] **Step 5: Docs.** In `docs/usage.md`, under "Add a Vault": `reader`, the three writes, the
  read-only rule ("only `reader` writes, and only these three"), `--ttl` and `--print`.

### Task 3: `vtbx check`

**Files:**
- Create:
  - `src/app/check.ts`
  - `test/check.test.ts`
- Modify:
  - `src/cli.ts`: the `check` command.
  - `docs/usage.md`: `check` with the summary shape.

**Interfaces:**
- Consumes:
  - `targetEnv` from Task 1;
  - `runDoctorCommand`, `runClientsCommand` and `runConsumptionCount` from `src/app/run.ts`;
  - the existing `--out` writers.
- Produces: `runCheck(o: { target: Target; root: string; env: NodeJS.ProcessEnv; outDir: string;
  now: Date }): Promise<{ exit: 0 | 1; summary: string[] }>`

- [ ] **Step 1: Write the failing tests in `test/check.test.ts`.**
  - `check: writes doctor, this-month and last-12-months reports under reports/<id>/` (a temp
    root).
  - `check: the this-month window is UTC month start to month end on primary; the summary shows
    the answered window from the report`. The fake answers a wider window.
  - `check: no token file and no VAULT_TOKEN: doctor only, clients skipped with "run: vtbx reader
    <id>", exit from doctor`.
  - `check: a token file Vault rejects: doctor.token fail with the reader hint, never a retry with
    VAULT_TOKEN`. Assert no call carries the env token.
  - `check: zero clients still writes the export and its count; a clients step with no export
    skips its count`.
  - `check: exit is 1 when any report has a fail, else 0`.
  - `check: primary down: exit 1, summary printed` (Review Focus 5).
  - `check: the summary is at most 6 lines and never contains a token`.
- [ ] **Step 2: Run** `node --test test/check.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Pick the token as: the target's token file when present, otherwise
  `env.VAULT_TOKEN`, with no fallback after a rejection. Errors that `runClientsCommand` maps to
  exit 2 or 3 become summary lines, not a crash.
- [ ] **Step 4: Run** `make verify`. Expected: all pass.

### Task 4: The test Vault and `make e2e`

**Files:**
- Create:
  - `scripts/test-vault.sh`: `up`, `down` and `status`.
  - `scripts/e2e.sh`
- Modify:
  - `Makefile`: `test-vault-up`, `test-vault-down` and `e2e` (`KEEP=1` keeps the Vault).
  - `.gitignore`: `.build/` if not present.
  - `.claude/CLAUDE.md` is private: do not edit it. Instead, state the `vtbx-vault` prefix and
    port in `docs/usage.md`.

**Interfaces:**
- Consumes: the `add`, `reader` and `check` CLI commands.
- Produces: `make e2e`, exit 0 on success, printing one line per step and no tokens.

- [ ] **Step 1: Write `scripts/test-vault.sh`.**
  - `up`:
    - check that the image exists and is arm64, with `podman image inspect`;
    - read `VAULT_LICENSE` from `.env` in a subshell;
    - generate a random dev root id into `.secrets/test-vault-root` (umask 077);
    - `podman run -d --name vtbx-vault -p 127.0.0.1:18870:8200 -e VAULT_LICENSE ...`
      `vault server -dev -dev-tls -dev-listen-address=0.0.0.0:8200 -dev-root-token-id=<id>`;
    - copy the dev CA to `.build/test-vault/ca.pem`;
    - wait for health 200, for up to 60 s.
  - `down`: removes the container, the root file and `.build/test-vault/`. Filter by the name
    `vtbx-vault` only.
  - `status`: one line.
  - Find the dev CA path inside the container from Vault's own `-dev-tls` log line or its
    documented default, and record it in a comment.
- [ ] **Step 2: Write `scripts/e2e.sh`.** Follow the spec's "make e2e" steps 1 to 4, 6 and 7
  against `.build/e2e/targets.json`.
  - Step 3, the client: as the dev root, enable `userpass`, create the user `e2e-user` with a
    random password, and log in once. Do it with curl, so no `vault` CLI is needed.
  - Step 4 reads `reports/test-vault/this-month/clients.json` and retries for up to 30 s for a
    client count of at least 1.
  - Step 6, the refusal: create a token with only the `default` policy, run `vtbx reader`, and
    expect exit 2 with the token file unchanged (compare an sha256 of the file, never the
    content).
  - Use `VAULT_TOKEN=$(cat .secrets/test-vault-root)` only inside the command that needs it, and
    unset `VAULT_TOKEN` before `check`.
  - Step 5 (option 2) is added in Task 5.
- [ ] **Step 3: Run** `make e2e`. Expected: every step `ok` and exit 0. Then run `podman ps
  --filter name=^vtbx-` and expect no container.
- [ ] **Step 4: Run** `make verify`. Expected: still green.

### Task 5: Option 2 `scripts/mint-reader.sh`, and the 0.4.0 docs

**Files:**
- Create: `scripts/mint-reader.sh`
- Modify:
  - `src/app/reader.ts`: `readerCommands` puts the `scripts/mint-reader.sh --addr <primary> --ca
    <ca> --out <token_file> --ttl <ttl>` line first.
  - `test/reader.test.ts`
  - `scripts/e2e.sh`: step 5.
  - Docs: `CHANGELOG.md` 0.4.0, README, `docs/usage.md`, `docs/STATE.md` (with the `make e2e`
    output).

**Interfaces:**
- Consumes: `readerCommands` (Task 2) and `scripts/e2e.sh` (Task 4).
- Produces: `scripts/mint-reader.sh --addr URL --ca FILE --out FILE [--ttl 24h]`.

- [ ] **Step 1: Failing test** `reader: --print shows the mint-reader.sh line first, with the
  target's primary, CA, token file and TTL`.
- [ ] **Step 2: Write `scripts/mint-reader.sh`.**
  - Bash with `set -euo pipefail`. It needs `vault` and `$VAULT_TOKEN`.
  - Preflight with `vault token capabilities` on the three paths, the same as `reader`. If any is
    missing, exit 2 naming it.
  - `vault policy write vault-toolbox-reader <repo>/policy/vault-toolbox-reader.hcl`
  - `vault write auth/token/roles/vault-toolbox-reader` with the role payload above.
  - `(umask 077; vault token create -role=vault-toolbox-reader -ttl=<ttl> -field=token >
    <out>.tmp) && mv`
  - Header comment: "same values as vtbx reader".
  - The `vault` CLI rejects `-tls-skip-verify` here: never pass it. Use `VAULT_CACERT` from
    `--ca`.
- [ ] **Step 3: e2e step 5.** Mint again with the script into the same token file, then run
  `check` again and expect it green.
- [ ] **Step 4: Run** `make verify`, `make ui-test` and `make e2e`. Expected: all green. Record
  the e2e output in `docs/STATE.md`.
