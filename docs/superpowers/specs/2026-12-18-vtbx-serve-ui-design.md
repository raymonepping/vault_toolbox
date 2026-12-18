# vault_toolbox phase 2: `vtbx serve` and the Toolbox UI

Status: written 2026-12-18 for Raymon's approval. Builds on v0 (`docs/design.md`, commit `ccf8d22`).

## Intent

Raymon checks Vault clusters for a living. Most are his own labs. Customer clusters reach him only as files the customer sends: activity exports, and maybe a filter. v0 answers both from a terminal. Phase 2 puts the same answers on one screen, for him: pick a lab, see whether it is healthy and how many clients it counts; drop in a customer's export, see the total, the movers and what to exclude. Mantra: API first, CLI driven, UI where possible. The engine stays the only place that knows Vault; the API is a thin shell over it, like the CLI; the UI only talks to the API.

## Goals

- `vtbx serve`: a local, read-only HTTP API over `src/app/run.ts`, on `127.0.0.1` only.
- Several lab targets from one config file, picked in the UI, each with its own addresses, CA and token file.
- Customer files handled in memory: nothing is written unless Raymon presses Save.
- A Vault daylight glass UI (house system, skill `vault-ui-design`, canonical Arcanium) with four screens: Health, Clients, Consumption, Saved.
- One process, one port: `vtbx serve` also serves the built UI.

## Non-goals

- No writes to Vault, ever. No new Vault paths beyond the reader policy.
- No live connection to customer clusters.
- No login, users or roles: one local user on one Mac.
- No remote access, no TLS on the local listener, no container.
- No dark mode (house system is light only).

## Anti-goals (a failure even if it works)

- The token reaches the browser, a response, a log or a saved file.
- Customer data is written to disk without Save, or saved anywhere outside `reports/`.
- The API listens beyond loopback, or a web page from another origin can trigger a Vault call.
- The UI computes findings itself. It renders what the engine returns.

## Constraints

- Engine: Node 24 or later (developed on 26), TypeScript by type stripping, zero runtime deps (unchanged).
- UI: its own package in `ui/` with its own deps; the engine never imports from `ui/`.
- House UI stack: Nuxt 4, Tailwind v4, `vault-glass.css` + `shell.css` from the skill, Hanken Grotesk + JetBrains Mono via `@fontsource-variable`, lucide icons.
- Reports keep the v0 contract (`kind`, `<instrument>.<check>` ids, subjects node | `cluster:<name>` | `report`).
- No em dashes in UI copy, docs or comments.
- Fix first, from `docs/STATE.md` "Parked for the serve phase": a cap on Vault response bodies, and a separate exit code (3) for unexpected errors without a stack.

## Approaches

1. **Engine API on `node:http`, Nuxt 4 UI built as a static SPA and served by `vtbx serve`** (chosen). One loopback port, no CORS, no proxy in production. The token lives only in the engine process. Dev uses `nuxt dev` on 18861 with a proxy to 18860.
2. Nuxt with Nitro server routes that import `run.ts` directly. Fewer moving parts, but there is no API of its own (breaks "API first"), and the token moves into the Nuxt process.
3. Hand-written HTML and JS served by `vtbx serve`, no UI deps. Smallest footprint, but it throws away the house components and makes the tables, forms and states hand-rolled.

Raymon handed over the how; approach 1 is the call.

## Targets

`config/targets.json` (committed; holds no secrets):

```json
{ "targets": [
  { "id": "key_rotation", "label": "key_rotation", "addrs": ["https://localhost:18701", "https://localhost:18700"],
    "ca_cert": "../key_rotation/vault-tls/ca-chain.pem", "token_file": ".secrets/reader-token" }
] }
```

- Paths resolve from the repo root. `id` matches `^[a-z0-9_-]+$`; ids are unique.
- Each run builds the same `Config` the CLI builds (`loadConfig` with an env made from the target), so every v0 rule holds: TLS verified, `https` needs a CA, `http` only to loopback, token from the file.
- The target list response says per target whether its token file is present and non-empty; it never reads the token into a response.
- A bad targets file is a startup error (exit 2) naming the file and the problem.

## API

Base `http://127.0.0.1:18860/api`. JSON in and out. Every response has `Cache-Control: no-store`.

| Method and path | Body | Answer |
|---|---|---|
| `GET /api/health` | | `{ ok: true, version }` |
| `GET /api/targets` | | `{ targets: [{ id, label, addrs, token: 'present' or 'missing' }] }` |
| `POST /api/run/doctor` | `{ target }` | run result |
| `POST /api/run/clients` | `{ target, addr?, start?, end?, filter?, entitlement? }` | run result |
| `POST /api/run/consumption/count` | `{ export, export_name?, filter?, entitlement? }` | run result |
| `POST /api/run/consumption/diff` | `{ old, new, old_name?, new_name?, filter? }` | run result |
| `POST /api/run/consumption/namespaces` | `{ export, export_name?, suggest_threshold_pct?, filter? }` | run result |
| `GET /api/runs/<run_id>/files/<name>` | | one rendered file (`.md`, `.csv`, or the clients activity export), as a download |
| `GET /api/saved` | | `{ saved: [{ path, kind, label, generated_at }] }` newest first |
| `GET /api/saved/<path>` | | the saved report JSON |
| `POST /api/saved` | `{ label, run_id }` | `{ path }` |

- A run result is `{ run_id, report, exit_code, files: [name] }`. The server keeps the full `CommandResult` of the last 20 runs in memory only (oldest dropped first; gone when serve stops), so downloads are exactly what the CLI writes and the response stays small even when a clients export is many MiB.
- `addr` on clients picks which of the target's addresses to ask (must be one of `addrs`; default the first). The Clients screen offers it as a picker when a target has more than one cluster.
- `export_name`, `old_name`, `new_name` are the dropped file names, used as `source` in the report; default `upload`.
- `export`, `old`, `new` are the parsed JSON of a Vault activity export (either schema v0 accepts). `filter` is a filter object (`exclude_namespaces`, `non_production_namespaces`), validated by the same rules as `loadFilter`.
- `start` and `end` use the v0 rules (date-only is UTC, a date-time needs a zone).
- Errors: `400 { error: { kind: 'usage' or 'input', message } }` for `UsageError` and `InputError`; `404` unknown path or target; `405` wrong method; `413` body over 32 MiB; `415` POST without `application/json`; `500 { error: { kind: 'internal', message: 'unexpected error' } }`, details only on the server's stderr, never a stack in a response.
- Request guard, on every request: `Host` must be `127.0.0.1:<port>` or `localhost:<port>`; if `Origin` is present it must be `http://127.0.0.1:<port>` or `http://localhost:<port>`; otherwise `403`. No CORS headers are ever sent. POST needs `Content-Type: application/json`, so a cross-site form cannot post.
- Save takes a `run_id`, never report content from the browser, so a page cannot plant files. It writes the server's own copy of that run. Unknown or expired `run_id` is `404`.
- What Save writes: the report JSON and its `.md` and `.csv`. For a clients run it also writes the activity export (your lab data, the input for a later diff). For consumption runs it never writes the uploaded customer exports: you already hold those files.
- Save is the only write. It writes under `reports/saved/<label>/` (label `^[A-Za-z0-9 _.-]{1,64}$`, spaces become `_`) using the v0 atomic writer: `<kind>-<generated_at as YYYYMMDDTHHMMSSZ>.json` plus its `.md` and `.csv` files. Saved paths in `GET` are relative to `reports/saved/` and are rejected if they escape it.
- Service layer change: the consumption commands accept an in-memory document or filter as well as a path, so the API never writes a temp file. `readDoc` keeps reading files for the CLI.
- `vtbx serve [--port 18860] [--targets config/targets.json]`. It serves `ui/.output/public` at `/` when that folder exists, with SPA fallback to `index.html`, and prints the URL. Without a built UI it serves the API only and says so.

## UI

Design read: an operator's check console for one expert user, Vault daylight glass, density 6, motion 2 (hover and press only, plus the live status dot while a run is in flight), variance 3. House rules win over generic defaults: light only, lucide icons, one ink hero per page.

The one memorable thing: every screen opens with a hero that states the verdict as a sentence built from the findings, not a dashboard of tiles. "key_rotation is healthy. 2 clusters, 2 nodes, nothing failing." Below it the evidence, quiet and dense.

Shell: frosted left rail with Health, Clients, Consumption, Saved; floating topbar with the target picker (Health and Clients only; disabled with a hint when the target's token is missing) and a Run button (ink). No footer chrome beyond the version.

```
+------+-------------------------------------------------------------+
| rail | [target: key_rotation v]                     [Run doctor]   |
|      +-------------------------------------------------------------+
| Hlth | HERO (ink): key_rotation is healthy.                         |
| Clnt |   2 clusters, 2 nodes, nothing failing.   12 ok 7 info 0 ... |
| Cons +-------------------------------------------------------------+
| Saved| cluster:vault-cluster-1ba1  (glass pane)                      |
|      |   https://localhost:18701  active  2.0.4 Enterprise  transit |
|      |   findings: Licence 3299 days, Token ok, Skew -1 s ...        |
|      | cluster:vault-cluster-53d1  (glass pane)                      |
|      |   https://localhost:18700  active  2.0.4  shamir              |
|      |   info: token not valid on this cluster; checks skipped       |
|      | [Download .md] [Download .csv] [Save]                         |
+------+-------------------------------------------------------------+
```

- **Health**: one glass pane per cluster with its nodes and their findings; fail and warn first inside each pane. Hint text shown under its finding.
- **Clients**: window picker (default last 12 full UTC months; quick choices: this month, last 12 months), optional entitlement, then the hero with the client total, then namespace, mount and month tables (tabular numerals, top N with "show all"). Download the activity export as well as `.md` and `.csv`.
- **Consumption**: a drop zone for one export (count, namespaces) or two (diff), an optional filter file, entitlement and threshold fields. The hero states the total or the change ("1,204 clients, up 8.3% since 2025"). Suggested excludes are shown as copyable patterns. A one-line notice says the files stay in memory until you press Save.
- **Saved**: saved reports grouped by label, newest first; opening one renders it with the same screen components as a live run, chosen by `kind`.
- States, every screen: empty (what to do next), running (skeleton in the final layout's shape, Run disabled), error (the API's message, plainly, with what to fix: missing token file names the file and the two `vault` commands from `docs/usage.md`), success.
- Severity is shown with the house status colours and a word (ok, info, warn, fail), never colour alone.
- Copy: sentence case, plain verbs, the button that says Save produces "Saved to reports/saved/<label>/".

## Testing and proof

- API: `node --test` against `startServer` on a random port with the fake Vault from `test/helpers/fake-vault.ts`: each route, each error code, the Host and Origin guard, the body cap, the token never appearing in any response or saved file, Save path containment.
- UI: Playwright in `ui/` against `vtbx serve` backed by the fake Vault and the synthetic fixtures (`test/fixtures/`): each screen's states, keyboard navigation, and an axe WCAG 2.1 AA scan of every screen with 0 violations (Arcanium's `a11y.spec.ts` as template).
- Visual: screenshots of every screen at 1440x900 and 390x844, reviewed in one batch.
- Live: `make serve` against key_rotation, the Health and Clients screens run for real, screenshots recorded in `docs/STATE.md`.
- `make verify` keeps passing (engine tests, tsc, gitleaks); `make ui-test` runs the Playwright suite.

## Decided by the builder (Claude) and open to correction

- Ports 18860 (serve) and 18861 (UI dev only); no other lab uses them.
- Save writes under `reports/saved/`, which is git-ignored.
- 32 MiB body cap for exports; Vault response bodies capped at 16 MiB in the client.
- Unexpected errors exit 3 in the CLI and answer 500 in the API.
- The UI imports the report types from `src/contract.ts` directly; no OpenAPI file in this phase. `docs/api.md` documents the API.
- Hero sentences are composed in the UI from severity counts and fields already in `report.data` (presentation, not findings). Where a needed field is missing (for example a diff's period labels), the engine adds it to `data`; the UI never derives a severity.
- Save trusts only the server's run cache (`run_id`), so no report validator is needed in this phase.
- The Playwright suite starts the fake Vault as its own process from a small script in `ui/tests/`, reusing `test/helpers/fake-vault.ts`.

## Left to the builder

Component breakdown, file layout inside `ui/`, Tailwind usage within the house tokens, exact skeleton shapes, and test structure.
