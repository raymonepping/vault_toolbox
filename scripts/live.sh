#!/usr/bin/env bash
# Live proof against the key_rotation lab. Exit 2 usage, 1 data mismatch, else 0.
set -euo pipefail
cd "$(dirname "$0")/.."

set -a
# shellcheck disable=SC1091
. ./.env.example
set +a

if ! test -s "$VAULT_TOKEN_FILE"; then
  echo "live: token file $VAULT_TOKEN_FILE is missing or empty; mint the reader token first (docs/usage.md)" >&2
  exit 2
fi

OUT=reports/live
mkdir -p "$OUT"
SUMMARY=()

# Findings (exit 1) are data; only exit 2 stops the run.
step() {
  local name=$1; shift
  local rc=0
  "$@" || rc=$?
  SUMMARY+=("$name: exit $rc")
  if [ "$rc" -eq 2 ]; then
    printf '%s\n' "${SUMMARY[@]}"
    echo "live: $name failed with a usage or input error" >&2
    exit 2
  fi
}

cli() { node src/cli.ts "$@"; }

# Only an export written by this run may feed consumption count.
rm -f "$OUT"/activity-*.json

step "doctor" cli doctor --out "$OUT"
step "clients" cli clients --out "$OUT"

# Newest export clients wrote; the name carries the date range.
export_file=$(ls -1 "$OUT"/activity-*.json 2>/dev/null | sort | tail -n 1 || true)
if [ -z "$export_file" ]; then
  SUMMARY+=("consumption count: skipped (no activity export written)")
else
  step "consumption count" cli consumption count --file "$export_file" --out "$OUT"
fi

# Second doctor run to a temp file, compared with the doctor.json written by the first.
step "doctor (second run)" bash -c 'node src/cli.ts doctor --json > "$0"' "$OUT/doctor-run2.json"

rc=0
node scripts/same-data.ts "$OUT/doctor.json" "$OUT/doctor-run2.json" || rc=$?
SUMMARY+=("doctor compare: exit $rc")
printf '%s\n' "${SUMMARY[@]}"
[ "$rc" -eq 2 ] && exit 2
[ "$rc" -eq 1 ] && exit 1
exit 0
