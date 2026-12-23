# DESIGN.md: vault_toolbox UI

The UI's visual contract. It follows the house system **Vault daylight glass**
(the `vault-ui-design` skill; canonical implementation Arcanium,
`arcanium/ui` and its `docs/frontend/config/DESIGN.md`). Values live in
`app/assets/css/main.css` (the skill's `vault-glass.css`, copied) and
`app/assets/css/shell.css` (the skill's `shell.css`, trimmed). Where this file
and the code disagree, the code wins: fix this file.

## World

Frosted glass panes over a pale, window-lit ground, black ink for text and the
primary action, strong status colours. Light only: no dark mode, and no page
turns dark. Each page has one ink pane, the verdict hero.

## Product character

A check console for one expert: Raymon, a Vault specialist, checking his own
labs live and customer clusters from exported files, often with someone
watching the same screen. Quick, clear, serious. It reads like a verdict
followed by its evidence, not a dashboard of tiles.

Design read: operator check console, density 6, motion 2, variance 3.

## The one memorable thing

Every screen opens with a hero that states the verdict as a sentence built
from the findings: "harbor_lab is healthy." with "2 clusters, 3 nodes" under
it, and the counts by severity on the right. Everything below is the
evidence, quiet and dense.

Hero sentence rules (`app/utils/verdict.ts`):

- no fail and no warn: "`<label>` is healthy."
- any fail: "`<label>` has `<n>` failing checks."
- else: "`<label>` needs attention: `<n>` warnings."

The UI counts findings by severity; it never decides a severity. Cluster and
node counts come from `report.data`.

## Audience and screens

| Screen | Reads | Hero sentence |
|---|---|---|
| Health | `POST /api/run/doctor` for the picked target | the verdict rules above |
| Clients | `POST /api/run/clients` for a target and window | "`<n>` clients in `<start>` to `<end>`" |
| Consumption | `POST /api/run/consumption/<mode>` with dropped exports | count "`<n>` clients"; diff "`<old>` to `<new>` clients (+d, +p%)", both signed; namespaces "`<n>` prefixes, `<m>` suggested excludes" |
| Saved | `GET /api/saved`, `GET /api/saved/<path>` | list "`<n>` saved reports."; a saved report renders like a live one |
| Login | `GET` and `POST /api/session` | "Sign in to vault_toolbox." (an `h1`: the page has no topbar) |

## Shell

- Frosted left rail: brand, Health, Clients, Consumption, Saved, and the
  version at the bottom (no other footer chrome). Active item is a raised white
  chip with ink text and a blue icon. The rail's glass runs the full page height;
  its contents are sticky.
- Floating glass topbar: the page title (`h1`) on the left; each screen
  teleports its own controls into `#topbar-actions`, always in this order:
  target picker (Health, Clients), the ink Run button ("Run doctor", "Run
  clients", "Run <mode>"), then Save. A saved report shows "All saved" and
  "Report JSON" there instead. Below 900px the controls wrap to a second row
  rather than cut the title. Below 640px Save shows only its icon; the word stays for screen readers.
- Below 900px the rail becomes a bottom tab bar with the same links; the page
  keeps 72px free below the content and `scroll-padding-bottom` stops keyboard
  scrolling above the bar.
- Skip link "Skip to content" first in tab order; `main#main-content`.
- Sign out: a `secondary-button` at the topbar's right end, after the screen's controls. Below 900px it
  stays on the title row and the controls wrap under it; below 640px it shows only its icon.

## Login

`/login` has no rail and no topbar (`layout: false`): a 440px column with the brand, the ink hero
"Sign in to vault_toolbox.", then one glass pane with the form. The field is labelled "Sign-in key"
above a `type=password`, `autocomplete=off` input (mono), focused on load. Under it: the error in
`--vg-critical` (`role="alert"`, the input gets `aria-invalid`), then where the key is
(`.secrets/serve-token` in the toolbox folder; `make open` copies it; do not let the browser save it:
Chrome ignores `autocomplete=off` on password fields). One ink "Sign in" button, full
width. Below the pane: "A sign-in lasts 12 hours. Restarting vtbx serve signs every browser out."

- Wrong key: "That key does not match .secrets/serve-token. Copy it again and paste the whole line."
- Empty field: "Paste the sign-in key first." (never sent).
- Any `401` from another call sends the browser to `/login?next=<page>`; after sign-in it returns
  there. `next` must be a path in this app, otherwise Health. A signed-in visit to `/login` goes on to `next`.

## Typography

- Hanken Grotesk Variable for UI, 14px base, line-height 1.6.
- JetBrains Mono Variable, only via `var(--font-mono)`, only for addresses,
  cluster names, file names and commands.
- Tabular numerals for counts, skew and tables.
- Hero sentence 26px/750 (21px on phones), tracking -0.025em; pane titles 15px/700.

## Colour

All from the tokens in `main.css`; tints are `color-mix` of a `--vg-hue-*`.

| Severity | Pill class | Text token |
|---|---|---|
| ok | `vg-pill--healthy` | `--vg-healthy` |
| info | `vg-pill--local` | `--vg-info` |
| warn | `vg-pill--pending` | `--vg-pending` |
| fail | `vg-pill--rejected` | `--vg-critical` |

Severity is always colour plus the word and an icon. Rows with fail or warn get
a faint wash (red 6%, amber 7%), never a coloured rail. Inside the hero the
tokens re-scope to light values; a zero count shows in `--vg-text-dim`.

## Components

Shared by every screen (`app/components/`):

- `VerdictHero`: sentence, optional detail line, optional counts by severity,
  optional live dot. The page's only ink pane.
- `FindingList`: findings with fail and warn first, severity pill, title,
  detail with the hint under it, subject at the row end (node address; nothing
  when it is the pane's own cluster, `ownSubject`). With `fold`, fail and warn
  stay in the open and ok plus info sit in one closed disclosure
  "<n> checks passed (<ok> ok, <info> info)"; a pane with no fail or warn shows
  only the disclosure.
- `SeverityPill`: one severity as a house pill. Warn and fail pills sit on an opaque
  white base under their tint, since their rows carry a wash of the same hue (AA on any ground).
- `RunStates`: empty, running, error and success slots, with a running
  default (hero with the live dot plus static skeleton panes in the result's
  shape) and an error default; one `role="status"` line for screen readers.
- `TargetPicker`: labelled select; missing-token targets read
  "(token missing)" and get a `token missing` pill; `requireToken` makes them
  unselectable (Clients).
- `WindowPicker` (Clients): "Last 12 months" and "This month" toggles, start
  and end dates (UTC), cluster and entitlement. The pressed toggle gets a 2px
  ink inset ring, like the Consumption mode buttons.
- `DropZone` (Consumption): one JSON file, parsed in the browser; a file over
  32 MiB (checked from its size, before reading) or that does not parse is refused
  there and never sent. Remove sits on the zone's
  right edge in every mode and width. The API's input error shows in red
  under the zones, naming the file; the hero then says "Consumption could not
  run."
- `CountsTable`: a pane with a table that shows the top 10 rows and "Show all
  <n>"; tables scroll sideways inside a focusable, labelled region on phones.
- `SaveAction`: the Save button and its dialog (label rule, inline error,
  "Writes this run's report files to reports/saved/<label>/."); success is a
  toast "Saved to reports/saved/<label>/" in a live region that always exists.
- `TokenFix`: the fix for a missing token file: what still runs, where the
  file is set (`config/targets.json`), and the two `vault` commands from
  `docs/usage.md`.

Screen result views (`HealthResult`, `ClientsResult`, `ConsumptionResult`)
take `report` (plus `runId` and `files` for downloads), so Saved renders a
stored report with the same component through `ReportView`. Downloads are one
row of `secondary-button`s under the evidence, one per rendered file. Each is a `<button>` that
fetches the file with the session header and saves it from a blob, so an expired session goes to
`/login` like any other call.

Buttons: `primary-button` (ink) for Run, one per screen; `secondary-button`
for Save, downloads, Remove, Copy and mode toggles. Links (saved labels) are
action blue `--vg-action-primary`, underlined. Disabled buttons use the house
primitive (opacity 0.45); they carry no meaning beyond "not available yet". Radius 12px panes, 9px controls, pills full.

## States

Every screen has all four:

- Empty: the hero says what Run will do for the picked target, or (Consumption)
  which file is still missing, or "Ready. Press Run <mode>.".
- Running: Run and the picker disabled, hero "Checking `<label>`." with the
  live dot, skeleton panes.
- Error: the API's message, plainly, in the hero.
- Success: verdict hero, then the evidence. When no node answers, the hero's
  second line reads "<n> nodes, none reachable." instead of "0 clusters".

Consumption keeps a notice under its inputs: "Exports stay in memory and are
never written to disk. Save writes the report files only."

Saved list: its hero is the count and where the files live ("Stored in
reports/saved/ on this machine, newest first."), or, when empty, how to save
one. It stays a hero so every screen opens the same way.

A missing token file is not an error for Health: the `TokenFix` notice shows
before and after the run, and doctor's own warn finding explains the skip.

## Motion

Hover and press only (180ms, `--vg-ease-out`), plus the live dot while a run
is in flight. `prefers-reduced-motion` zeroes all of it. No skeleton shimmer.

## Accessibility

axe WCAG 2.1 AA: 0 violations on every screen and state (`tests/a11y.spec.ts`),
at 1440 and 390 wide, the login page empty and with the wrong-key error included. Specs import `test`
from `tests/signed-in.ts`, which signs each context in with the stack's key (read in Node, never logged). `tests/screens.spec.ts` writes the review screenshots
of every screen and state to `test-results/screens/`. Labels above or beside every control, visible focus
rings, scrollable regions focusable, `<html lang="en">`, `color-scheme: light`.

## Anti-patterns

No eyebrow labels on every section, no em or en dashes, no decorative dots, no
gradient text, no nested cards, no second dark pane, no opacity-faded meaning,
no colour without a word, no raw `monospace` stack.
