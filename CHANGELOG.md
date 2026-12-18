# Changelog

## 0.1.0 - 2026-12-18

- Report contract: severities `ok|info|warn|fail`, sorted lists, byte-stable output, exit codes 0, 1, 2.
  `kind` names the data shape (`doctor`, `clients`, `consumption.count`, `consumption.diff`, `consumption.namespaces`).
  Finding ids are `<instrument>.<check>` in snake_case. A subject is a node address, `cluster:<name>` or `report`.
- `doctor`: per-node health, seal, version, clock skew; per cluster (its active node): token, licence, mounts, auth methods. A cluster that does not accept the token gets an `info`, not a `fail`.
- `clients`: client counts per namespace, mount and month, plus the activity export.
- `consumption`: `count`, `diff` and `namespaces` on activity exports, with filter file and entitlement.
- Renderers: human, Markdown, CSV (`en` and `eu` locale); atomic file writer.
- `policy/vault-toolbox-reader.hcl`: six read-only paths.
- `make live` and `scripts/live.sh`: live proof harness, run against key_rotation on 2026-12-18.
- `--start` and `--end` take `YYYY-MM-DD` (UTC) or an ISO time with `Z` or an offset; a time without a zone is refused.
