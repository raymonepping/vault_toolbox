# vtbx onboarding: add a Vault, mint a reader, check it (0.4.0)

## Intent

Getting health and client numbers for a running Vault should take three short commands. The
four-lab run on 2026-12-23 took hand work at every step:
- four settings per Vault (every node address, the CA, the token file);
- a reader token that needed a policy, a token role, the child-policy subset rule and, twice, a
  regenerated root;
- a default clients window that skips the current month;
- three commands for one answer.

Raymon uses vtbx first on his own labs, and later on customer Vaults.

## Goals

1. `vtbx add <id>` saves a target: addresses, CA and token file. It checks that the target answers.
   The CLI and `serve` share it (`config/targets.json`).
2. `vtbx reader <id>` gets a reader token for that target. It uses the admin token in
   `$VAULT_TOKEN` to write the reader policy and a token role, then mints through the role. Without
   enough rights, it writes nothing and prints what is missing plus the commands an admin can run.
3. `vtbx check <id>` gives the answer in one command:
   - health (`doctor`) on every address;
   - clients for this month and for the last 12 full months;
   - a consumption count on each export;
   - one short summary, with reports in `reports/<id>/`.
4. `doctor` and `clients` accept `--target <id>`, which takes the place of `--addr`,
   `VAULT_CACERT` and `VAULT_TOKEN_FILE`.
5. A disposable one-node Vault Enterprise (`make test-vault-up` / `-down`) and `make e2e`, which
   runs add, reader (both ways), check and teardown against it.
6. Option 2, built after option 1: `scripts/mint-reader.sh`. It does the same mint with only the
   `vault` CLI, so a customer's admin can run it. `vtbx reader --print` prints its invocation.

## Non-goals

- Node discovery. `sys/ha-status` returns cluster-internal addresses (`vault-1:8200`), not the
  host ports a lab publishes. Addresses stay explicit (`--addr`, repeatable).
- Namespaces. The client counters and the reader policy live in the root namespace.
- An "add target" form in the UI. The UI picks up whatever `add` wrote.
- Changing the customer-file path (`consumption` on exports).

## Anti-goals: a failure even if it works

- Any instrument (`doctor`, `clients`, `consumption`) gaining write access. Only `reader` writes,
  and only the policy, the role and the mint.
- A token printed, logged, put in a report or put in a URL. Only paths are shown.
- vtbx creating or asking for a root token.
- A partial write that leaves a broken setup without saying so.

## Constraints

- Node 24+, TypeScript by type stripping, zero runtime dependencies, `node:test`.
- Exit codes:
  - 0: no `fail`;
  - 1: any `fail`;
  - 2: a usage or input error, with nothing written;
  - 3: an unexpected error.
- No em dashes in docs, comments or output.
- Containers: prefix `vtbx-`, container name `vtbx-vault` (one dash, after the prefix). Images
  must be arm64. Driven through a wrapper script, never raw podman in docs.
- The licence comes from `VAULT_LICENSE` in `.env`. The wrapper reads it; nothing prints it.
- `VAULT_SKIP_VERIFY` stays a usage error. `https` needs a CA.

## Approaches

1. **All inside vtbx (chosen first).** `add`, `reader` and `check` are Node commands.
   - `reader` has its own small writer (PUT/POST). The instruments never receive it.
   - Pros: one tool, no `vault` CLI needed, tested with the fake Vault and the test Vault.
   - Cost: the client gains write methods, and the fakes need write routes.
2. **vtbx plus a shell script for minting (built second).** `scripts/mint-reader.sh` uses the
   `vault` CLI. It is the portable file for a customer's admin.
3. Print only, never mint. Dropped: Raymon wants minting.

Raymon chose 1, then 2.

## Design

### `vtbx add <id> --addr URL [--addr URL]... [--ca FILE] [--primary URL] [--label L] [--token-file F] [--targets FILE]`

- The id must match `^[a-z0-9_-]+$`. `--token-file` defaults to `.secrets/<id>-reader-token`.
  `--targets` defaults to `config/targets.json`, and every target command accepts it.
- Each address gets `sys/health`, unauthenticated, as `doctor` does it. Output is one line per
  address: reachable or not, its mode and its version.
  - If no address is reachable: exit 2, nothing written.
  - If some are not: warn, and save the target anyway.
- The targets file is written atomically and sorted by id, in the same format as today.
  Re-adding an id replaces it and says "updated".
- `--ca` is stored as given, relative to the repo root when it lies inside it. It must be a
  readable file. Outside the root it is stored absolute; the shell expands `~`. (Builder call.)
- **`primary`:** the address `reader` and `clients` use, stored as an optional `primary` field
  that `serve` ignores. Candidates are reachable `active` nodes whose health is not a DR or
  performance secondary. With exactly one candidate cluster, `add` stores its active address.
  With more than one (a seal Vault next to the primary), it exits 2 and lists them, and
  `--primary URL` picks one. (Builder call.)

### `vtbx targets [--targets FILE]`

One line per target:
- id;
- address count;
- the token file;
- `present` or `missing` (stat only, as `tokenState` already does);
- `open` when the token file is readable by group or others.

### `vtbx reader <id> [--ttl 24h] [--print] [--targets FILE]`

- **The admin token** comes from `$VAULT_TOKEN` only. `VAULT_TOKEN_FILE` stays the reader's,
  so the two never mix.
- **No admin token, or `--print`:**
  - print the policy file path and the commands of option 2 (`scripts/mint-reader.sh ...`);
  - print the equivalent raw `vault` commands;
  - exit 0, nothing written.
- **The node:** the target's `primary`. If its health is not `active`, or it reports a DR or
  performance secondary, exit 2: a token minted on a secondary is not valid on the primary.
- **Preflight:** one `POST sys/capabilities-self` covering these three paths (answer read under
  `data`):

  | Path | Needs |
  | --- | --- |
  | `sys/policies/acl/vault-toolbox-reader` | create or update |
  | `auth/token/roles/vault-toolbox-reader` | create or update |
  | `auth/token/create/vault-toolbox-reader` | update |

  If any is missing: exit 2, nothing written. Print each missing path with its capability, then
  the `--print` output.
- **The writes, in order:**
  1. `PUT sys/policies/acl/vault-toolbox-reader` with the content of
     `policy/vault-toolbox-reader.hcl`.
  2. `POST auth/token/roles/vault-toolbox-reader` with:
     - `allowed_policies=vault-toolbox-reader`
     - `orphan=true`
     - `renewable=false`
     - `token_explicit_max_ttl=<ttl>`
     - `token_no_default_policy=true`

     `orphan=true` is needed because a child dies with its parent, and lab admin tokens rotate
     hourly.
  3. `POST auth/token/create/vault-toolbox-reader` with `ttl=<ttl>`.
- **The token file:**
  - an old reader token is not revoked: it has no `default` policy, so no `revoke-self`, and it
    dies at its own TTL. A failed mint never leaves you without a token. (Builder call.)
  - the new token goes to the token file through a temp file created `wx` with mode 600, then a
    rename;
  - `.secrets/` is created with mode 700 if absent.
- **A failure after step 1 or 2:** exit 1, saying which steps are done, so it is safe to run
  again. The steps are idempotent.
- **Output:** for example `reader token for vault_sync: ttl 24h, policy vault-toolbox-reader,
  written to .secrets/vault_sync-reader-token (0600)`. Never the token.
- **`--ttl`:** accepts `<n>h` or `<n>m`, from 10m to 768h. The default is 24h. Vault may clamp
  it to the mount's maximum, so the output shows the TTL from the mint response. (Builder call.)

### `vtbx check <id> [--out DIR] [--targets FILE]`

- **The token:** the target's token file when present, otherwise `$VAULT_TOKEN`, otherwise none.
  With none, `doctor` runs its unauthenticated checks and the clients steps are skipped, with the
  hint `run: vtbx reader <id>`. There is no fallback: a token file that Vault rejects gives the
  `doctor.token` fail with that hint, never a retry with `$VAULT_TOKEN`. `make e2e` unsets
  `VAULT_TOKEN` before `check`. (Builder call.)
- **The runs:**
  1. `doctor` on all addresses;
  2. `clients` this month (UTC month start to month end; Vault clamps it) on `primary`;
  3. `clients` for the default last 12 full months, on `primary`;
  4. `consumption count` on each export written by steps 2 and 3. Zero clients still writes an
     export. A clients step that wrote none skips its count; its own findings say why.
- The summary shows the window Vault answered, read from the report. (Builder calls.)
- **Where the reports go:** `--out` defaults to `reports/<id>/`, with subfolders `this-month/`
  and `last-12-months/` for clients and their consumption count. Each run replaces the files
  from its previous run.
- **Summary:** no more than about 6 lines.

  ```
  vault_sync   healthy: 2 clusters, 4 nodes, 0 fail, 0 warn
  this month   5 clients (Vault answered 2026-06-01 to 2026-12-31)
  last 12 mo   0 clients
  reports      reports/vault_sync/
  ```

- **Exit code:** the worst over all reports: 1 if any `fail`, otherwise 0. Usage errors exit 2.

### `--target <id>` on `doctor` and `clients`

It fills the addresses, the CA and the token file from the target. Explicit `--addr` or
environment values next to `--target` are a usage error, so no command mixes two sources.

### Test Vault: `scripts/test-vault.sh up|down|status`, through `make test-vault-up|test-vault-down`

- **Image:** `hashicorp/vault-enterprise:2.2.2-ent`, already pulled. The script checks that it is
  arm64.
- **Container:** `vtbx-vault`, on `127.0.0.1:18870`, started with
  `vault server -dev -dev-tls -dev-listen-address=0.0.0.0:8200`.
- **Dev root token:** the script generates it (`-dev-root-token-id`) into
  `.secrets/test-vault-root` (0600). It is dev only and dies with the container.
- **Licence:** `VAULT_LICENSE` is read from `.env` in a subshell and passed with `-e VAULT_LICENSE`.
  It is never echoed.
- **CA:** copied out to `.build/test-vault/ca.pem`.
- **Ready check:** `up` waits until `sys/health` answers 200.
- **`down`:** removes the container, `.secrets/test-vault-root` and `.build/test-vault/`. It
  touches only `vtbx-` resources.

### `make e2e`

All against a temp targets file under `.build/`:
1. `test-vault-up`, then `vtbx add test-vault --addr https://127.0.0.1:18870
   --ca .build/test-vault/ca.pem`.
2. `VAULT_TOKEN` = dev root: `vtbx reader test-vault`, which mints.
3. Create one client: enable `userpass`, create a user and log in once (in the script, with the
   dev root).
4. `vtbx check test-vault`. It asserts:
   - `doctor` 0 fail;
   - this month reports at least 1 client, retried for up to 30 s while Vault aggregates;
   - every report file exists.
5. Option 2: `scripts/mint-reader.sh` mints a second time, then `check` runs again.
6. Refusal: a token without the rights (a token made with only the `default` policy) runs
   `vtbx reader`. It asserts exit 2 and no change to the token file.
7. `test-vault-down`, unless `KEEP=1`.

### Option 2: `scripts/mint-reader.sh --addr URL --ca FILE --out FILE [--ttl 24h]`

- It needs bash, the `vault` CLI and `$VAULT_TOKEN`.
- It does the same preflight (`vault token capabilities`), writes the same policy from
  `policy/vault-toolbox-reader.hcl` and the same role, and mints.
- It writes the token with `umask 077` and never prints it.
- The values are identical to `vtbx reader`. Its header comment says that.

### Docs

- `docs/usage.md`: a new "Add a Vault" section with the three commands. It states the read-only
  rule: only `reader` writes, and what it writes.
- README quick start, `docs/api.md` (unchanged API), CHANGELOG 0.4.0, `docs/STATE.md`.

## Done means

- `make verify` is green, with new tests for:
  - `add`: none reachable, some reachable, re-add, a bad id, a bad CA;
  - `targets`;
  - `reader`:
    - preflight refusal names each missing path, and nothing is written;
    - the happy-path write order and payloads;
    - token file mode 600;
    - a `primary` that is a secondary is refused;
    - `--print`;
    - no `$VAULT_TOKEN`;
    - the token never in stdout or stderr;
  - `check`: the exit code is the worst over the reports, and it runs with and without a token;
  - `--target` conflicts with `--addr`.
- `make ui-test` is still green.
- `make e2e` is green on the Mac, and its output is recorded in `docs/STATE.md`.

## Left to the builder

- Module layout (for example `src/app/onboard.ts`, plus a writer in `src/vault/`).
- Summary wording within the shape above.
- How e2e asserts the client count: it reads `clients.json`.
