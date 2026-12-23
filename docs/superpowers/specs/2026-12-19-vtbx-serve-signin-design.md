# vtbx serve sign-in (design)

## Why

`vtbx serve` has no authentication. The Host and Origin guard stops other browser origins, but not
another account or process on the same machine: anything that reaches 127.0.0.1:18860 can run doctor
and clients with the reader token and read saved reports. That is fine on a one-person laptop and wrong
on a shared host. Raymon wants sign-in on the UI without LDAP or Keycloak.

## Approaches

- **A. Key file plus session cookie (chosen by Raymon).** Serve owns a random key in a mode-600 file; the
  UI signs in once with it and gets an HttpOnly cookie. No Vault needed, no dependency.
- B. Local username and password file (`vtbx serve passwd`, scrypt). Per-person identity; more code and a
  password file to manage. Only worth it if several people really share one host.
- C. Sign in with a Vault token checked via `lookup-self`. Vault as the identity source; fails whenever no
  Vault is reachable, which is the customer-file case.

## Design (A)

- **Key:** `<root>/.secrets/serve-token`, 32 random bytes as 64 hex characters plus newline. Created on
  first start with `O_EXCL` and mode 600 if missing. If it exists and is readable by group or others, or
  is empty or malformed, serve refuses to start (exit 2) and says `chmod 600 <path>` or how to recreate it.
  Serve prints the file's path, never the key.
- **Session:** `POST /api/session {key}` compares in constant time (SHA-256 of both, `timingSafeEqual`).
  Success: `204` and `Set-Cookie: vtbx_session=<32 random bytes hex>; HttpOnly; SameSite=Strict; Path=/;
  Max-Age=43200`. Wrong key: `401`. Sessions live in memory (a restart signs everyone out), expire after
  12 hours, and are capped at 32 (oldest dropped). `DELETE /api/session` signs out and clears the cookie.
  `GET /api/session` answers `{ signed_in }`.
- **What needs a session:** every `/api/*` route except `GET /api/health` and `/api/session`. Without a
  valid cookie: `401 {error:{kind:'unauthorized', message:'Sign in first.'}}`. Static UI files stay open:
  they hold no data. The Host/Origin guard stays and runs first; the session check runs before the content-type rule and body caps, so an unsigned client gets a body read only on `POST /api/session`, capped at 1 KiB (`413` above it, refused early when the declared length is over).
- **Brute force:** no rate limit; a 256-bit key cannot be guessed. (Controller call.)
- **UI:** a `/login` screen (label above a password-type field, "Sign in" button, inline error). Any `401`
  from the API sends the user to `/login` and back to the page they wanted after sign-in. A "Sign out"
  action in the shell. Same Vault daylight glass system, one ink hero on the login page.
- **`make open` (controller call):** `pbcopy < .secrets/serve-token` then open the login page. The key
  never appears in a URL or in process arguments, which other local accounts can read. macOS only.
- **Dev mode:** works through the Vite proxy unchanged (same origin, the `X-Vtbx-Session` header passes).

## Non-goals

User accounts, roles, TLS on the listener, remote binding, OIDC/LDAP, persistent sessions.

## Done means

API tests for every rule above (key creation and mode refusal, wrong key 401, a 200 session id with no
Set-Cookie, expiry, cap, sign-out then reuse 401, every protected route 401 without the `X-Vtbx-Session`
header, a cookie alone 401, health and static open; see the revision below). Playwright: sign-in,
wrong key, redirect after 401, sign-out; axe 0 on the login page at 1440 and 390. Docs (`docs/api.md`,
`docs/usage.md` trust boundary, README, CHANGELOG 0.3.0, STATE) match. `make verify`, `make ui-test` green;
review and ponytail-audit loop until clean; commit with commit_gh.

## Revision: header, not cookie (2026-12-19)

The final review found that browsers scope cookies by host, not by port: `vtbx_session` on 127.0.0.1
went to every local port, so a page another account serves on 127.0.0.1:<other> would receive it.
Raymon chose option 1. `POST /api/session` now returns `200 {"session":"<64 hex>"}` and sets no
cookie; every protected request sends `X-Vtbx-Session`, and the server ignores cookies. The UI keeps
the id in `localStorage` (`vtbx_session`), which is scoped to scheme, host and port, and drops it on
sign-out or any `401`. Downloads became buttons that fetch with the header and save from a blob URL,
so an expired session on a download goes to `/login` too. The session id never goes in a URL.
Lifetime, cap, constant-time compare, guard order and the open routes are unchanged.
