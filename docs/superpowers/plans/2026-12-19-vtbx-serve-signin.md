# vtbx serve sign-in Implementation Plan

> **Note:** Task 3 replaced the session cookie below with the `X-Vtbx-Session` header (see the spec's "Revision: header, not cookie").

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put a key-file sign-in with an HttpOnly session cookie in front of every data route of `vtbx serve`, with a login screen in the UI.

**Architecture:** A new `src/api/session.ts` owns the key file, the in-memory sessions and the `/api/session` routes; `server.ts` checks the session cookie after the Host/Origin guard and before routing. The UI gets a `/login` page, a 401 redirect in `useApi`, and a sign-out action.

**Tech Stack:** Node 24+ (`node:crypto`, `node:fs`), `node:test`; Nuxt 4 SPA, Playwright, axe.

**Spec:** docs/superpowers/specs/2026-12-19-vtbx-serve-signin-design.md

## Global Constraints

- Zero runtime dependencies; imports end in `.ts`; no enums or namespaces; `import type` for types.
- Never print, log, return or save the sign-in key or a session id, not even in an error. Print only the key file's path.
- Key file `<root>/.secrets/serve-token`: 64 hex chars + newline, created with `O_EXCL` and mode 600; group/other-readable, empty or malformed is exit 2 with a fix hint.
- Cookie: `vtbx_session=<64 hex>; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`. Sessions in memory, 12 h, max 32 (oldest dropped).
- Unauthorized: `401 {"error":{"kind":"unauthorized","message":"Sign in first."}}`. Open routes: `GET /api/health`, `GET|POST|DELETE /api/session`, static UI files.
- The Host and Origin guard runs first and is unchanged; the session check runs before the content-type rule and body caps (no body is read for an unsigned client).
- UI: Vault daylight glass (skill `vault-ui-design`): tokens only, AA contrast, one ink hero per page, label above input.
- No em dashes in code, docs or copy. Version 0.3.0.

## Review Focus

1. A request with a valid cookie from a forged Host or Origin must still be 403 (guard first).
2. A cookie for an expired or evicted session is 401, and the UI recovers by sending the user to `/login`.
3. A key file replaced on disk while serve runs: the key is read at start; document that a restart picks up a new key.
4. The key must never reach a URL, a log line, an error body or a report.
5. Tests must not depend on a real `.secrets/` folder: every test root is a temp dir.

---

### Task 1: Sign-in on the API

**Files:**
- Create: `src/api/session.ts`, `test/api-session.test.ts`
- Modify: `src/api/server.ts`, `src/cli.ts` (serve prints the key file path), `test/helpers/api.ts` (signed-in helper), the other `test/api-*.test.ts` (use the helper), `docs/api.md`, `docs/usage.md`, `Makefile` (`open` target), `README.md`, `CHANGELOG.md` (0.3.0), `src/contract.ts` (VERSION 0.3.0)

**Interfaces:**
- Produces: `loadOrCreateKey(root: string): string` (throws `UsageError` with the fix hint); `createSessions(key: string, now?: () => number)` returning `{ register(r): void, check(cookieHeader: string | undefined): boolean }`; `startServer` gains the session check and keeps its signature (key loaded from `root`).
- `make open`: `pbcopy < .secrets/serve-token && open http://127.0.0.1:18860/login`.

- [ ] **Step 1: Failing tests** in `test/api-session.test.ts`: "creates the key file with mode 600 on first start"; "refuses to start when the key file is readable by others (exit 2 hint names chmod 600)"; "refuses an empty or malformed key file"; "wrong key is 401 and sets no cookie"; "right key is 204 with HttpOnly, SameSite=Strict, Path=/, Max-Age=43200"; "every protected route is 401 without a cookie" (loop over the registered routes); "health and static files stay open"; "a forged Host with a valid cookie is still 403"; "an expired session is 401" (inject `now`); "the 33rd session evicts the oldest"; "sign-out clears the session and the cookie"; "no response body or log line contains the key".
- [ ] **Step 2:** Run `node --test test/api-session.test.ts`: fails.
- [ ] **Step 3: Implement** `session.ts` and wire it into `server.ts` and `cli.ts`; update the helper and existing API tests to sign in.
- [ ] **Step 4:** `make verify` green.
- [ ] **Step 5:** Docs: `docs/api.md` (session routes, 401, cookie), `docs/usage.md` (key file, `make open`, restart picks up a new key, updated trust boundary: other accounts cannot read a mode-600 key; root can), README, CHANGELOG 0.3.0.

### Task 2: Login screen and sign-out in the UI

**Files:**
- Create: `ui/app/pages/login.vue`, `ui/tests/signin.spec.ts`
- Modify: `ui/app/composables/useApi.ts` (401 handling, `signIn`, `signOut`, `session`), `ui/app/layouts/default.vue` (sign-out action; login page without the rail), `ui/tests/stack.ts` (stack root gets a mode-600 key; tests sign in), the existing specs (sign in first via a shared fixture), `ui/tests/a11y.spec.ts`, `ui/tests/screens.spec.ts`, `ui/DESIGN.md`

**Interfaces:**
- Consumes: Task 1 routes `GET|POST|DELETE /api/session`, the `401 unauthorized` body.
- `useApi()` gains `session(): Promise<{signed_in: boolean}>`, `signIn(key: string): Promise<void>`, `signOut(): Promise<void>`; any other call that gets `401` navigates to `/login?next=<current path>`.

- [ ] **Step 1: Failing tests** in `ui/tests/signin.spec.ts`: "an unsigned visit to /health lands on /login and returns to /health after sign-in"; "a wrong key shows the error inline and stays on /login"; "sign out returns to /login and the API answers 401 again"; "the key field is a password field with a visible label"; a11y 0 on `/login` at 1440 and 390.
- [ ] **Step 2:** Implement; existing specs sign in through one fixture.
- [ ] **Step 3:** `make ui-build`, `make ui-test`, screenshots of `/login` at 1440x900 and 390x844 (normal and wrong-key), one fix pass.
- [ ] **Step 4:** `make verify` green; `ui/DESIGN.md` and docs updated.
