#!/usr/bin/env bash
# Live proof against the key_rotation lab. Exit 2 usage or input error, 1 data mismatch or a step that crashed, else 0.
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

# Exit 0 and 1 (findings) are data. Exit 2 (usage) and anything else (3 = unexpected error) stop the run.
step() {
  local name=$1; shift
  local rc=0
  "$@" || rc=$?
  SUMMARY+=("$name: exit $rc")
  case $rc in
    0|1) ;;
    2) printf '%s\n' "${SUMMARY[@]}"; echo "live: $name failed with a usage or input error" >&2; exit 2 ;;
    *) printf '%s\n' "${SUMMARY[@]}"; echo "live: $name failed unexpectedly (exit $rc)" >&2; exit 1 ;;
  esac
}

# shellcheck disable=SC2329 # called through step
cli() { node src/cli.ts "$@"; }

# Only an export written by this run may feed consumption count.
rm -f "$OUT"/activity-*.json

step "doctor" cli doctor --out "$OUT"
step "clients" cli clients --out "$OUT"

# Newest export clients wrote; the name carries the date range.
shopt -s nullglob
exports=("$OUT"/activity-*.json)
shopt -u nullglob
export_file=""
[ ${#exports[@]} -gt 0 ] && export_file=$(printf '%s\n' "${exports[@]}" | sort | tail -n 1)
if [ -z "$export_file" ]; then
  SUMMARY+=("consumption count: skipped (no activity export written)")
else
  step "consumption count" cli consumption count --file "$export_file" --out "$OUT"
fi

# Second doctor run to a temp file, compared with the doctor.json written by the first.
# shellcheck disable=SC2016 # $0 expands in the inner shell
step "doctor (second run)" bash -c 'node src/cli.ts doctor --json > "$0"' "$OUT/doctor-run2.json"

rc=0
node scripts/same-data.ts "$OUT/doctor.json" "$OUT/doctor-run2.json" || rc=$?
SUMMARY+=("doctor compare: exit $rc")
printf '%s\n' "${SUMMARY[@]}"
[ "$rc" -eq 2 ] && exit 2
[ "$rc" -eq 1 ] && exit 1
exit 0
