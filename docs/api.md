# vtbx serve API

Base `http://127.0.0.1:18860/api`, loopback only. JSON in and out. Every response has
`Cache-Control: no-store`. Read-only towards Vault; the only write is Save.

| Method and path | Body | Answer |
|---|---|---|
| `GET /api/health` | | `{ ok, version }` (open) |
| `GET /api/session` | | `{ signed_in }` (open) |
| `POST /api/session` | `{ key }` | `200 { session }` (64 hex); a wrong key is `401` (open) |
| `DELETE /api/session` | | `204`, revokes the header's session; safe to repeat (open) |
| `GET /api/targets` | | `{ targets: [{ id, label, addrs, token, token_file_open? }] }`, `token` is `present` or `missing`; `token_file_open: true` when group or others can read the token file (stat only). Read once at start; a missing targets file gives `[]` |
| `POST /api/run/doctor` | `{ target }` | run result |
| `POST /api/run/clients` | `{ target, addr?, start?, end?, filter?, entitlement? }` | run result |
| `POST /api/run/consumption/count` | `{ export, export_name?, filter?, entitlement?, utilization?, utilization_name? }` | run result |
| `POST /api/run/consumption/diff` | `{ old, new, old_name?, new_name?, filter? }` | run result |
| `POST /api/run/consumption/namespaces` | `{ export, export_name?, suggest_threshold_pct?, filter? }` | run result |
| `GET /api/runs/<run_id>/files/<name>` | | one rendered file as a download |
| `POST /api/saved` | `{ label, run_id }` | `{ path }`, relative to `reports/saved/` |
| `GET /api/saved` | | `{ saved: [{ path, kind, label, generated_at }] }`, newest first |
| `GET /api/saved/<label>/<file>.json` | | the saved report JSON |

## Sign-in

Every route above except `GET /api/health` and `/api/session`, and any other `/api` path, answers
`401 {"error":{"kind":"unauthorized","message":"Sign in first."}}` without a valid session. A request
carries its session as the header `X-Vtbx-Session: <64 hex>`; cookies are ignored. The check runs after
the Host and Origin guard, so a forged Host is `403` even with a valid session. `POST /api/session`
compares the key in constant time and returns a new session id; it sets no cookie. Its body is capped at
1 KiB (`413` above), since it is open to clients without a session. Sessions are in
memory, last 12 hours, at most 32 (oldest dropped). The key is the
mode-600 file `.secrets/serve-token`, read at start; a restart picks up a new key. Static UI files stay open.

Every response carries `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. An HTML page gets:

```
Content-Security-Policy: default-src 'self'; script-src 'self' 'sha256-...'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'
```

`script-src` lists one hash per inline script in that file (`application/json` blocks excepted), computed
when the file is served. Every other response gets `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`.

## Runs and the cache

A run result is `{ run_id, report, exit_code, files: [name] }`. The server keeps the full result of
the last 20 runs in memory, and at most 256 MiB of rendered files (oldest dropped first, the newest
always kept, gone when serve stops). `run_id` is 32 hex chars.
`export`, `old` and `new` are parsed JSON of a Vault activity export; a dropped file that is not one
is `400`. Each of `export`, `old`, `new` and `filter` may be at most 32 MiB as compact JSON, else `400`
naming the field (`old is larger than 32 MiB`); the UI checks the file size before reading it. A count
that is a numeric string (`"12"`) counts as its number with a `warn`; any other non-number in a count
field is `400` naming the field path. `start` and `end` follow the CLI rules. The clients activity
query has its own 120 s timeout and is not resent on timeout; other Vault calls use 5 s and up to two retries.

## Save

Save takes a `run_id`, never report content from the browser, and writes the server's copy of that
run under `reports/saved/<label>/` with the atomic writer.

- Label: `^[A-Za-z0-9 _.-]{1,64}$`, spaces become `_`, a label of only dots is refused. Anything else is `400`.
- Files: `<kind>-<YYYYMMDDTHHMMSSZ from generated_at>.json` plus the same base's `.md`, and `.csv`
  files where the instrument has tables (doctor has none). A clients run also writes its activity
  export as `<base>-activity.json`. Uploaded customer exports are never written.
- Saving the same run to the same label again overwrites the same names. A different run that would
  get the same name (same kind, same second) gets `_<first 8 chars of its run_id>` after the stamp.
- The label folder must be a real folder directly under `reports/saved/`: a symlink, or a path that
  resolves elsewhere, is `400` and nothing is written or deleted. On a case-insensitive disk a label
  that only differs in case from an existing one is `400` naming the existing label.
- Unknown or evicted `run_id`: `404`.
- The list reads only files named like a saved report (`<kind>-<stamp>[_<id>].json`) one level under
  `reports/saved/` whose JSON has `tool: "vault_toolbox"` and a `kind`; activity exports, other files,
  unreadable and symlinked label folders are skipped.
- `GET /api/saved/<path>` resolves the real path inside `reports/saved/`. `..`, `.`, empty, backslash
  or NUL segments, non-`.json` names and symlinks pointing outside are `404`.

## Static UI

`GET` and `HEAD` for any path outside `/api` serve `uiDir` (`ui/.output/public`). Unknown paths fall
back to `index.html`; a resolved file must stay inside `uiDir` (a symlink out is `404`). Content type
comes from the extension (html, js, mjs, css, json, svg, png, woff2, ico, txt, map), else
`application/octet-stream`. A missing `/api/...` route is a JSON `404`, never `index.html`. Without
`uiDir`, `GET /` is `404` with `UI not built: run make ui-build`.

## Errors and guard

Error body: `{ error: { kind: 'usage' | 'input' | 'not_found' | 'internal' | 'unauthorized', message } }`.
`400` usage or input, `401` unauthorized (no valid session, see Sign-in), `403` guard, `404` unknown path, target, run or file, `405` wrong method,
`413` body over 65 MiB (refused from `Content-Length` before reading when it is declared), `415` POST without `application/json`, `500` message `unexpected error`
(details on stderr only). An upload the client drops mid-body ends quietly, with no stack on stderr.

Guard on every request: `Host` must be `127.0.0.1:<port>` or `localhost:<port>`; a present `Origin`
must be `http://` plus one of those; else `403`. No CORS headers are sent. `vtbx serve --dev-ui-port <p>`
(only `make ui-dev`, with 18861) adds `127.0.0.1:<p>` and `localhost:<p>` to both lists, so the Nuxt dev
server can proxy `/api` without rewriting Host or Origin.
