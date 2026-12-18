# vtbx serve and the Toolbox UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local read-only HTTP API (`vtbx serve`) over the v0 engine, and a Vault daylight glass UI on top of it with Health, Clients, Consumption and Saved screens.

**Architecture:** `src/api/` is a thin shell over `src/app/run.ts`, like `src/cli.ts`: it builds a `Config` per lab target, calls the service functions, keeps recent run results in memory and maps errors to HTTP codes. `ui/` is a Nuxt 4 SPA generated to static files that `vtbx serve` serves on the same loopback port; the browser talks only to `/api`.

**Tech Stack:** Engine: Node 24+ (dev on 26), TypeScript by type stripping, `node:http`, `node:test`, zero runtime deps. UI (`ui/` only): Nuxt 4, Vue 3, Tailwind v4, `@fontsource-variable/hanken-grotesk`, `@fontsource-variable/jetbrains-mono`, `@lucide/vue`, Playwright, `@axe-core/playwright`.

**Spec:** `docs/superpowers/specs/2026-12-18-vtbx-serve-ui-design.md` (builds on `docs/design.md`).

## Global Constraints

- Engine: Node 24 or later, `"type": "module"`, imports end in `.ts`, no enums, no namespaces, `import type` for types, zero runtime dependencies. The engine never imports from `ui/`.
- Read-only towards Vault, always. No new Vault paths beyond `policy/vault-toolbox-reader.hcl`.
- Never print, return, log or save a token, not even in an error. Tokens come only from a target's `token_file`.
- TLS is never weakened; every run builds its `Config` through `loadConfig`.
- API binds `127.0.0.1` only; default port `18860`; UI dev server `18861`.
- Request guard on every request: `Host` must be `127.0.0.1:<port>` or `localhost:<port>`; a present `Origin` must be `http://127.0.0.1:<port>` or `http://localhost:<port>`; else `403`. No CORS headers ever. POST needs `Content-Type: application/json` (else `415`).
- Request body cap 32 MiB (`413`). Vault response body cap 16 MiB.
- Error bodies: `{ error: { kind: 'usage' | 'input' | 'not_found' | 'internal', message } }`; `500` message is exactly `unexpected error`, details only on stderr, never a stack in a response.
- Every API response has `Cache-Control: no-store`.
- Customer exports are never written to disk. Save is the only write and goes under `reports/saved/<label>/` with the v0 atomic writer.
- Report contract unchanged in shape: `kind`, ids `<instrument>.<check>`, subjects node address | `cluster:<name>` | `report`. Additions go into `data` only.
- UI follows the house system: load the `vault-ui-design` skill (Vault daylight glass, canonical `~/Documents/VSC/HashiCorp/Vault/arcanium/arcanium/ui`), light only, one ink hero per page, lucide icons, tokens only, AA contrast verified. Also load `frontend-design:frontend-design` and `design-taste-frontend` and apply their anti-slop and copy rules where they do not conflict with the house system (the house system wins).
- No em dashes or en dashes in UI copy, docs, comments or output text.
- Sorted lists and time only in `generated_at` (v0 rule) still hold for reports.
- Commit only when Raymon asks, only with `commit_gh --no-hook`.

## Review Focus

1. A dropped file that is not an activity export (a filter, random JSON, a binary, a 40 MB file): a plain 400 or 413 naming the file, shown inline on the Consumption screen; never a 500 or a hang.
2. A target whose token file is missing, or whose token Vault rejects: the target list says `missing`, the Health run returns the v0 fail finding, the UI shows it with the fix; never a 500.
3. A lab that is down: the doctor run returns its unreachable fail findings within the configured timeout and the UI leaves the running state.
4. Run pressed twice quickly, or two tabs: both runs complete independently, the run cache stays bounded at 20, the Run button is disabled while its own run is in flight.
5. Path tricks in Save labels and saved paths (`../x`, `/etc/passwd`, `%2e%2e`, a symlink out of `reports/saved/`): rejected with 400 or 404, nothing written or read outside `reports/saved/`.

---

### Task 1: Engine hardening and in-memory inputs

**Files:**
- Modify: `src/vault/client.ts`, `src/cli.ts`, `src/app/run.ts`, `src/activity/filter.ts`, `src/instruments/consumption.ts`, `README.md`, `docs/usage.md`
- Test: `test/client.test.ts`, `test/cli.test.ts`, `test/run-inputs.test.ts` (new), `test/consumption-diff.test.ts`

**Interfaces:**
- Produces: `export type Input = string | { raw: unknown; name: string }` in `src/app/run.ts`: a file path, or an already parsed JSON value with a display name.
- Produces: `readDoc(input: Input): ActivityDoc` (replaces the path-only version) and `readFilter(input: Input): Filter` in `src/app/run.ts`; `parseFilter(raw: unknown, source: string): Filter` in `src/activity/filter.ts` (`loadFilter` becomes read + JSON.parse + `parseFilter`).
- Produces: `CountOpts.file?: Input`, `CountOpts.filter?: Input`; diff `old?: Input`, `new?: Input`, `filter?: Input`; namespaces `file?: Input`, `filter?: Input`; `ClientsOpts.filter?: Input`. The report `source` is the path or the `name`.
- Produces: diff report `data.old_period` and `data.new_period`, each `{ start, end }` from the documents' `start_time` and `end_time`.
- Produces: CLI exit code `3` for unexpected errors.

- [ ] **Step 1: Failing tests.**
  - `client.test.ts` "a response body over 16 MiB is VaultUnreachable with reason 'response too large (over 16 MiB)'" (fake route returning 17 MiB; the request is aborted, not buffered whole).
  - `cli.test.ts` "an unexpected error exits 3 with 'unexpected error: <message>' on stderr and no stack" (inject a failing `io.now` or equivalent seam; assert stderr has no `    at ` line).
  - `run-inputs.test.ts`: "count from { raw, name } equals count from the same file, with source = name"; same for diff and namespaces; "filter from { raw, name } equals filter from file"; "a raw value that is not an export is InputError naming the name"; "parseFilter rejects arrays and objects with neither key, naming the source".
  - `consumption-diff.test.ts` "diff data carries old_period and new_period".
- [ ] **Step 2: Run** `node --test test/` and see the new tests fail.
- [ ] **Step 3: Implement.** Cap in `client.ts` by counting bytes on `data` and destroying the request past 16 MiB. In `cli.ts`, wrap the dispatch: `UsageError`/`InputError` stay exit 2; any other error prints `unexpected error: <message>` and returns 3. Keep the "never echo file content" rule for raw inputs too.
- [ ] **Step 4: Docs.** README and `docs/usage.md` exit codes: add `3 unexpected error`.
- [ ] **Step 5: Run** `make verify`. Expected: all green, gitleaks no leaks.

### Task 2: Targets, server core, `vtbx serve`

**Files:**
- Create: `src/api/targets.ts`, `src/api/server.ts`, `config/targets.json`, `test/api-server.test.ts`, `test/helpers/api.ts`
- Modify: `src/cli.ts` (subcommand `serve`), `Makefile` (target `serve`), `.gitignore` (keep `reports/` ignored; nothing new)

**Interfaces:**
- Produces: `export interface Target { id: string; label: string; addrs: string[]; ca_cert?: string; token_file: string }` and `loadTargets(path: string, root: string): Target[]` (throws `UsageError` naming the file: not JSON, no `targets` array, bad id `^[a-z0-9_-]+$`, duplicate id, empty `addrs`).
- Produces: `targetEnv(t: Target, root: string): NodeJS.ProcessEnv` that returns only `VTBX_ADDRS`, `VAULT_CACERT` (absolute, when set) and `VAULT_TOKEN_FILE` (absolute). It never copies `process.env`, so stray `VAULT_TOKEN` or `VAULT_SKIP_VERIFY` cannot leak in.
- Produces: `tokenState(t: Target, root: string): 'present' | 'missing'` (stat only, size > 0; never reads content).
- Produces: `startServer(o: { port: number; root: string; targetsPath: string; uiDir?: string; now?: () => Date }): Promise<{ url: string; port: number; close(): Promise<void> }>` binding `127.0.0.1`. `port: 0` picks a free port (tests).
- Produces: route table helper inside `server.ts` that later tasks extend: `route(method, pattern, handler)`, with `handler(req: ApiRequest): Promise<ApiResponse>`, `ApiRequest { params: Record<string,string>; query: URLSearchParams; body: unknown }`, `ApiResponse { status: number; json?: unknown; text?: string; headers?: Record<string,string> }`.
- Produces: `test/helpers/api.ts` `call(url, method, path, { body?, headers? })` returning `{ status, headers, json, text }`.
- Produces: `vtbx serve [--port 18860] [--targets config/targets.json]`; `make serve`.

- [ ] **Step 1: Failing tests** in `api-server.test.ts`:
  - "GET /api/health is { ok: true, version }" with `Cache-Control: no-store`.
  - "GET /api/targets lists id, label, addrs and token present|missing, never a token" (temp token file with a synthetic `hvs.FAKE...` value; assert the response text does not contain it).
  - "Host other than 127.0.0.1:<port> or localhost:<port> is 403"; "Origin http://evil.example is 403"; "matching Origin is allowed"; "no Access-Control-* header on any response".
  - "POST without application/json is 415"; "body over 32 MiB is 413"; "unknown path 404 { error.kind: 'not_found' }"; "wrong method 405".
  - "a handler that throws a plain Error gives 500 { kind: 'internal', message: 'unexpected error' } and no stack in the body".
  - `loadTargets`: bad JSON, missing array, bad id, duplicate id, empty addrs, each a UsageError naming the file; `targetEnv` ignores `process.env.VAULT_TOKEN` and `VAULT_SKIP_VERIFY`.
- [ ] **Step 2: Run** `node --test test/api-server.test.ts`; expect failures.
- [ ] **Step 3: Implement** `targets.ts` and `server.ts` (body read with a byte counter, JSON parse error is `400 input 'body is not valid JSON'`), the `serve` subcommand (prints `vtbx serve: http://127.0.0.1:<port>`; a bad targets file exits 2), `config/targets.json` with the key_rotation target exactly as in the spec, `make serve`.
- [ ] **Step 4: Run** `make verify`; expect green.

### Task 3: Run routes, run cache and downloads

**Files:**
- Create: `src/api/runs.ts`, `test/api-runs.test.ts`
- Modify: `src/api/server.ts` (register routes)

**Interfaces:**
- Consumes: `startServer`, `route`, `Target`, `targetEnv`, `Input`, the five `run*` functions from `src/app/run.ts`.
- Produces: `RunCache` (last 20 `CommandResult`s keyed by `run_id`, a random 16-byte hex id; oldest dropped first), `get(id)`, `put(result): string`.
- Produces routes: `POST /api/run/doctor { target }`, `POST /api/run/clients { target, addr?, start?, end?, filter?, entitlement? }`, `POST /api/run/consumption/count { export, export_name?, filter?, entitlement? }`, `POST /api/run/consumption/diff { old, new, old_name?, new_name?, filter? }`, `POST /api/run/consumption/namespaces { export, export_name?, suggest_threshold_pct?, filter? }`, each answering `200 { run_id, report, exit_code, files: string[] }`; `GET /api/runs/<run_id>/files/<name>` answering the file text with `Content-Disposition: attachment; filename="<name>"` and a content type by extension (`.json` application/json, `.md` text/markdown, `.csv` text/csv).
- Mapping: unknown target `404`; `addr` not in the target's `addrs` is `400 usage`; `UsageError` `400 usage`; `InputError` `400 input`. Filter in a body is `{ raw, name: 'filter' }`; export names default to `upload`. Clients passes `addr: [addr ?? target.addrs[0]]` to the service. `top` is 10, `csvLocale` `'en'`.

- [ ] **Step 1: Failing tests** in `api-runs.test.ts`, with the fake Vault and the fixtures in `test/fixtures/`:
  - "doctor run against a fake two-node target returns the same findings as runDoctorCommand" and `exit_code`.
  - "clients run returns files including the activity export, downloadable by name"; "addr not in the target is 400 usage".
  - "consumption count, diff and namespaces from in-memory exports match the CLI service results" (Review Focus 1: "a filter object posted as export is 400 input naming 'upload'"; "a 33 MiB body is 413").
  - "a target with a missing token file: clients is 400 usage naming the token file; doctor runs and returns its no-token warn" (Review Focus 2).
  - "an unreachable target returns 200 with the doctor unreachable fail findings within the timeout" (Review Focus 3; target pointing at a closed loopback port, timeout 500 ms).
  - "run cache keeps 20: the 21st run evicts the first; downloading an evicted run is 404"; "two concurrent runs both succeed with different run_ids" (Review Focus 4).
  - "no response or download contains the synthetic token".
- [ ] **Step 2: Run**; expect failures. **Step 3: Implement.** **Step 4: Run** `make verify`; green.

### Task 4: Save, saved reports and static UI serving

**Files:**
- Create: `src/api/saved.ts`, `test/api-saved.test.ts`, `docs/api.md`
- Modify: `src/api/server.ts`, `docs/usage.md`, `docs/STATE.md`

**Interfaces:**
- Consumes: `RunCache`, `writeFiles` from `src/io/write.ts`.
- Produces routes: `POST /api/saved { label, run_id }` → `200 { path }` (path relative to `reports/saved/`); `GET /api/saved` → `{ saved: [{ path, kind, label, generated_at }] }` newest first; `GET /api/saved/<path>` → the saved report JSON.
- Save writes `<kind>-<YYYYMMDDTHHMMSSZ from generated_at>.json` plus that base's `.md` and `.csv` files from the cached result; for a `clients` run also the activity export; never the uploaded customer exports. Label rule `^[A-Za-z0-9 _.-]{1,64}$`, spaces become `_`, a label of only dots is rejected.
- Produces static serving: when `uiDir` exists, `GET /` and any non-`/api` path serve files from it, unknown paths fall back to `index.html`, the resolved file path must stay inside `uiDir`. Without `uiDir`, `GET /` answers `404` with a one-line message `UI not built: run make ui-build`.

- [ ] **Step 1: Failing tests** in `api-saved.test.ts`:
  - "save a doctor run writes json, md and csv under reports/saved/<label>/ and lists it"; "save a clients run also writes the activity export"; "save a consumption count run never writes the uploaded export".
  - "GET /api/saved/<path> returns the report"; "unknown run_id is 404".
  - Review Focus 5: labels `../x`, `/etc`, `..`, `a/b`, 65 chars are 400; `GET /api/saved/..%2F..%2Fpackage.json`, `GET /api/saved/%2e%2e/x` and a symlink inside `reports/saved/` pointing outside are 404; nothing is written outside the temp `reports/saved/`.
  - Static: "serves index.html at / and for /health (SPA fallback)"; "a path escaping uiDir is 404"; "API routes still win over static".
  - Tests use a temp `root` so `reports/saved/` is a temp folder.
- [ ] **Step 2: Run**; fail. **Step 3: Implement.** **Step 4: Docs:** `docs/api.md` (every route, body, answer, error codes, the guard, the cache, Save rules), `docs/usage.md` section "vtbx serve", `docs/STATE.md` section. **Step 5: Run** `make verify`; green.

### Task 5: UI foundation, shell and Health screen

**Files:**
- Create: `ui/` Nuxt 4 app: `ui/package.json`, `ui/nuxt.config.ts`, `ui/app/app.vue`, `ui/app/layouts/default.vue`, `ui/app/assets/css/main.css` (from the skill's `vault-glass.css`), shell styles (from the skill's `shell.css`), `ui/app/composables/useApi.ts`, `ui/app/composables/useTargets.ts`, `ui/app/components/` (finding list, severity pill, verdict hero, state blocks), `ui/app/pages/index.vue` (redirect to `/health`), `ui/app/pages/health.vue`, `ui/DESIGN.md`, `ui/playwright.config.ts`, `ui/tests/stack.ts`, `ui/tests/health.spec.ts`, `ui/tests/a11y.spec.ts`
- Modify: `Makefile` (`ui-install`, `ui-build`, `ui-dev`, `ui-test`), `.gitignore` (`ui/.output/`, `ui/.nuxt/`, `ui/node_modules/`, `ui/test-results/`, `ui/playwright-report/`), `.gitleaks.toml` (allowlist `ui/node_modules/`, `ui/.output/`, `ui/.nuxt/`)

**Interfaces:**
- Consumes: the API from Tasks 2 to 4; report types imported from `../../src/contract.ts` (type-only).
- Produces: `useApi()` with `targets()`, `run(kind, body)`, `fileUrl(runId, name)`, `save(label, runId)`, `saved()`, `savedReport(path)`; errors surface as `{ kind, message }`.
- Produces: shared components later screens reuse: `VerdictHero` (props: sentence, counts by severity), `FindingList` (props: findings; fail and warn first; severity as colour plus word; hint under the detail), `RunStates` (empty, running skeleton, error, success slots), `TargetPicker`.
- Produces: `ui/tests/stack.ts` that starts a fake Vault (reusing `test/helpers/fake-vault.ts`) for a healthy two-cluster lab and a down lab, writes a temp targets file (http loopback, temp token files with synthetic values), and starts `vtbx serve` with `uiDir` = `ui/.output/public` on port 18862. Playwright `webServer` runs it.
- Nuxt: `ssr: false`, `nitro.preset: 'static'`, generated with `nuxt generate`; dev proxy `/api` to `http://127.0.0.1:18860`; `app.head.htmlAttrs.lang = 'en'`, meta `color-scheme: light`.

- [ ] **Step 1: Load skills** `vault-ui-design`, `frontend-design:frontend-design`, `design-taste-frontend`. Write `ui/DESIGN.md` from the spec's UI section and the house contract (structure of Arcanium's `docs/frontend/config/DESIGN.md`).
- [ ] **Step 2: Failing Playwright tests:** `health.spec.ts` "healthy target: hero reads '<label> is healthy.' with cluster and node counts, one glass pane per cluster"; "down target: hero says it is failing, unreachable findings shown, Run enabled again after the run" (Review Focus 3); "missing token: picker marks it and the screen shows the token-file fix" (Review Focus 2); "Run is disabled while running" (Review Focus 4). `a11y.spec.ts` "health has 0 axe WCAG 2.1 AA violations".
- [ ] **Step 3: Implement** the shell (rail: Health, Clients, Consumption, Saved; topbar: target picker, Run), the Health page, states. Hero sentence rules: no fail and no warn → "`<label>` is healthy."; any fail → "`<label>` has `<n>` failing checks."; else "`<label>` needs attention: `<n>` warnings."; second line "`<c>` clusters, `<n>` nodes" from `data`.
- [ ] **Step 4: Run** `make ui-build` and `make ui-test`; green. **Step 5:** screenshots of Health at 1440x900 and 390x844 into `ui/test-results/`; review against the house rules and fix in one pass. **Step 6:** `make verify` green.

### Task 6: Clients screen

**Files:**
- Create: `ui/app/pages/clients.vue`, `ui/app/components/` (window picker, totals block, counts table with top N and show all), `ui/tests/clients.spec.ts`
- Modify: `ui/tests/a11y.spec.ts`

**Interfaces:**
- Consumes: `useApi`, `VerdictHero`, `FindingList`, `RunStates`, `TargetPicker`.
- Window picker: default last 12 full UTC months; quick choices "This month" and "Last 12 months"; custom start and end as dates (sent as `YYYY-MM-DD`, read as UTC by the engine); cluster picker when the target has more than one address (sends `addr`); optional entitlement number.
- Hero: "`<N>` clients in `<window>`" (tabular numerals), second line the breakdown entity, non-entity, ACME, secret sync; empty window: "No client activity in this window." with the reason that the current month is excluded by default.
- Downloads: activity export, `.md`, `.csv` via `fileUrl`.

- [ ] **Step 1: Failing tests:** "default run shows total, namespace, mount and month tables"; "this month quick choice sends this month's dates"; "empty window shows the no-activity hero"; "cluster picker sends addr"; "export download has the dated file name"; a11y 0 violations for clients.
- [ ] **Step 2: Implement.** **Step 3: Run** `make ui-build`, `make ui-test`, screenshots both sizes, one fix pass. **Step 4:** `make verify`.

### Task 7: Consumption screen

**Files:**
- Create: `ui/app/pages/consumption.vue`, `ui/app/components/` (drop zone, mode switch count, diff, namespaces; suggested-excludes list with copy), `ui/tests/consumption.spec.ts`, `ui/tests/fixtures/` (copies of the synthetic `test/fixtures/` exports and filter, plus `not-an-export.json`)
- Modify: `ui/tests/a11y.spec.ts`

**Interfaces:**
- Consumes: `useApi`, shared components.
- Files are read in the browser with `File.text()` and `JSON.parse`; a parse failure is shown inline under the drop zone naming the file and is never sent. The file name goes as `export_name`, `old_name`, `new_name`. Optional filter file is sent as `filter`. Fields: entitlement (count), suggest threshold percent (namespaces, default 1).
- A notice on the screen: "Files stay in memory until you press Save. Uploaded exports are never saved."
- Heroes: count "`<N>` clients" (with the unfiltered note when a filter is set, from the finding detail); diff "`<old>` to `<new>` clients (`<+d>`, `<pct>`%)" with the periods from `data.old_period` and `data.new_period`; namespaces "`<k>` prefixes, `<s>` suggested excludes".

- [ ] **Step 1: Failing tests:** count, diff and namespaces each render their hero and tables from the fixtures; "a filter file changes the count and shows the unfiltered note"; Review Focus 1: "a non-export JSON shows the API's input error inline naming the file", "an unparsable file is rejected in the browser and no request is sent", "a 40 MB file shows the 413 message"; "suggested exclude copy button copies the pattern"; a11y 0 violations.
- [ ] **Step 2: Implement.** **Step 3: Run** `make ui-build`, `make ui-test`, screenshots both sizes, one fix pass. **Step 4:** `make verify`.

### Task 8: Saved screen and Save everywhere

**Files:**
- Create: `ui/app/pages/saved/index.vue`, `ui/app/pages/saved/[...path].vue`, `ui/app/components/` (save dialog with label field, report view by kind), `ui/tests/saved.spec.ts`
- Modify: Health, Clients and Consumption pages (Save button and downloads), `ui/tests/a11y.spec.ts`

**Interfaces:**
- Consumes: `useApi().save`, `saved`, `savedReport`; the screen components of Tasks 5 to 7, chosen by `report.kind`, so a saved report renders exactly like a live one (read-only: no Run).
- Save dialog: label field (label above input, the rule shown as helper text, error below), button "Save"; success toast "Saved to reports/saved/`<label>`/".

- [ ] **Step 1: Failing tests:** "save a health run, then it appears under its label in Saved and opens with the same panes"; "save a consumption run: the notice and the saved file list show no export"; "invalid label shows the rule inline and sends nothing"; a11y 0 violations for saved list and a saved report.
- [ ] **Step 2: Implement.** **Step 3: Run** `make ui-build`, `make ui-test`, screenshots, one fix pass. **Step 4:** `make verify`.

### Task 9: Visual pass, live proof, docs

**Files:**
- Modify: `docs/STATE.md`, `README.md`, `docs/usage.md`, `CHANGELOG.md` (0.2.0), `ui/DESIGN.md`

- [ ] **Step 1:** Screenshots of every screen and state (Health healthy, failing, missing token; Clients with data, empty; Consumption count, diff, namespaces, input error; Saved list, saved report) at 1440x900 and 390x844 in one batch; review against `vault-ui-design` non-negotiables and the anti-slop copy audit; fix in one pass; one confirming round at most.
- [ ] **Step 2:** `make ui-test`: all specs and axe 0 violations on every screen.
- [ ] **Step 3 (controller, live):** with key_rotation up and the reader token present, `make ui-build && make serve`; run Health and Clients against key_rotation in the browser (Playwright, headed or headless) and take screenshots; record the result in `docs/STATE.md`.
- [ ] **Step 4:** Docs: README (what `make serve` gives, the four screens), `docs/usage.md` (serve, targets file, Save rules), `CHANGELOG.md` 0.2.0, `docs/STATE.md`. No em dashes.
- [ ] **Step 5:** `make verify` and `make ui-test` green.
