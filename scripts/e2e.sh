#!/usr/bin/env bash
# make e2e: add, reader, check against the throwaway Vault. KEEP=1 keeps the container.
# State lives under .build/e2e/. No token is printed. Exit 0 all ok, 1 a step failed.
set -euo pipefail
cd "$(dirname "$0")/.."

URL=https://127.0.0.1:18870
CA=.build/test-vault/ca.pem
E2E=.build/e2e
TARGETS=$E2E/targets.json
REPORTS=$E2E/reports/test-vault
TOKEN_FILE=.secrets/test-vault-reader-token
cli() { node src/cli.ts "$@"; }

cleanup() {
  rm -f "$TOKEN_FILE"
  if [ "${KEEP:-}" = 1 ]; then
    echo "kept vtbx-vault; remove it with: make test-vault-down"
  else
    ./scripts/test-vault.sh down >/dev/null
  fi
}
trap cleanup EXIT
ok() { echo "ok $1"; }
fail() { echo "FAIL $1: $2" >&2; exit 1; }

# Authenticated call with the dev root; the token only lives inside this function's curl config.
vcurl() { # method path [json]
  # Token via -K on stdin, body via a 0600 file: neither is ever in argv.
  local root; root=$(cat .secrets/test-vault-root)
  if [ -n "${3:-}" ]; then (umask 077; printf '%s' "$3" > "$E2E/body"); else : > "$E2E/body"; fi
  printf 'header = "X-Vault-Token: %s"\n' "$root" | curl -s --cacert "$CA" -K - -X "$1" \
    --data-binary @"$E2E/body" -w '\n%{http_code}' "$URL/v1/$2"
}

rm -rf "$E2E"; mkdir -p "$E2E"; rm -f "$TOKEN_FILE"

# 1. up, add
./scripts/test-vault.sh up >/dev/null || fail up "see test-vault.sh output"
ok up
cli add test-vault --addr "$URL" --ca "$CA" --targets "$TARGETS" >/dev/null || fail add "vtbx add exited $?"
grep -q '"primary"' "$TARGETS" || fail add "no primary stored"
ok add

# 2. reader mints
(VAULT_TOKEN=$(cat .secrets/test-vault-root) cli reader test-vault --targets "$TARGETS" >/dev/null) \
  || fail reader "vtbx reader exited $?"
[ -s "$TOKEN_FILE" ] || fail reader "token file missing"
[ "$(stat -f %Lp "$TOKEN_FILE")" = 600 ] || fail reader "token file mode is not 600"
ok reader

# 3. one client: userpass login
pw=$(uuidgen)
r=$(vcurl POST sys/auth/userpass '{"type":"userpass"}'); [ "${r##*$'\n'}" = 204 ] || fail userpass "enable answered ${r##*$'\n'}"
r=$(vcurl POST auth/userpass/users/e2e-user "{\"password\":\"$pw\"}"); [ "${r##*$'\n'}" = 204 ] || fail userpass "user answered ${r##*$'\n'}"
code=$(printf '{"password":"%s"}' "$pw" | curl -s -o /dev/null -w '%{http_code}' --cacert "$CA" --data-binary @- "$URL/v1/auth/userpass/login/e2e-user")
[ "$code" = 200 ] || fail login "answered $code"
ok client-login

# 4. check, retried up to 30 s until this month shows at least 1 client
unset VAULT_TOKEN
n=0; rc=0
for i in $(seq 1 10); do
  rc=0; cli check test-vault --targets "$TARGETS" --out "$REPORTS" >"$E2E/check.out" || rc=$?
  n=$(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
    const f=(o)=>{ if(o&&typeof o==="object"){ for(const k of Object.keys(o)){ if(/^(total_?clients|clients)$/i.test(k)&&typeof o[k]==="number") return o[k]; const v=f(o[k]); if(v!==undefined) return v; } } };
    console.log(f(r)??0)' "$REPORTS/this-month/clients.json" 2>/dev/null || echo 0)
  [ "$rc" -eq 0 ] && [ "$n" -ge 1 ] && break
  sleep 3
done
[ "$rc" -eq 0 ] || fail check "vtbx check exited $rc (see $E2E/check.out)"
[ "$n" -ge 1 ] || fail clients "this month shows $n clients after 30 s"
for f in doctor.json this-month/clients.json last-12-months/clients.json; do
  [ -s "$REPORTS/$f" ] || fail reports "$REPORTS/$f missing"
done
ok "check (0 fail, this month $n clients)"

# 5. mint-reader.sh: the vault-CLI-only mint into the same token file, then check again
mrc=0
pre=$(shasum -a 256 "$TOKEN_FILE")
(VAULT_TOKEN=$(cat .secrets/test-vault-root) ./scripts/mint-reader.sh --addr "$URL" --ca "$CA" --out "$TOKEN_FILE" --ttl 1h >"$E2E/mint.out" 2>&1) || mrc=$?
[ "$mrc" -eq 0 ] || fail mint-reader "mint-reader.sh exited $mrc (see $E2E/mint.out)"
[ "$(shasum -a 256 "$TOKEN_FILE")" != "$pre" ] || fail mint-reader "token file did not change"
[ "$(stat -f %Lp "$TOKEN_FILE")" = 600 ] || fail mint-reader "token file mode is not 600"
rc=0; cli check test-vault --targets "$TARGETS" --out "$REPORTS" >"$E2E/check2.out" || rc=$?
[ "$rc" -eq 0 ] || fail mint-reader "vtbx check after mint-reader.sh exited $rc (see $E2E/check2.out)"
ok "mint-reader.sh (token file replaced, mode 600, check 0 fail)"

# 6. refusal: a default-only token cannot run reader
tmp=$(vcurl POST auth/token/create '{"policies":["default"],"ttl":"10m","no_parent":true}')
[ "${tmp##*$'\n'}" = 200 ] || fail refusal "could not create the default-only token"
before=$(shasum -a 256 "$TOKEN_FILE")
rc=0
dt=$(printf '%s' "${tmp%$'\n'*}" | node -e 'console.log(JSON.parse(require("fs").readFileSync(0,"utf8")).auth.client_token)')
(VAULT_TOKEN=$dt \
  cli reader test-vault --targets "$TARGETS" >"$E2E/refusal.out" 2>&1) || rc=$?
[ "$rc" -eq 2 ] || fail refusal "expected exit 2, got $rc"
grep -q '^missing  .*sys/' "$E2E/refusal.out" || fail refusal "exit 2 without the missing-capability message (see $E2E/refusal.out)"
[ "$(shasum -a 256 "$TOKEN_FILE")" = "$before" ] || fail refusal "token file changed"
ok "refusal (exit 2, missing capability named, token file unchanged)"
rc=0
(VAULT_TOKEN=$dt ./scripts/mint-reader.sh --addr "$URL" --ca "$CA" --out "$TOKEN_FILE" >"$E2E/refusal2.out" 2>&1) || rc=$?
[ "$rc" -eq 2 ] || fail refusal-script "expected exit 2, got $rc"
grep -q '^missing  .*sys/' "$E2E/refusal2.out" || fail refusal-script "no missing line (see $E2E/refusal2.out)"
[ "$(shasum -a 256 "$TOKEN_FILE")" = "$before" ] || fail refusal-script "token file changed"
ok "refusal, script (exit 2, missing capability named, token file unchanged)"

# The dev root and licence must not be in the container's command line.
if [ -n "$(podman inspect vtbx-vault --format '{{.Config.Cmd}}' | grep -F -f .secrets/test-vault-root || true)" ]; then
  fail argv "dev root found in container Cmd"
fi
ok "no dev root in container Cmd"

echo "e2e green"
