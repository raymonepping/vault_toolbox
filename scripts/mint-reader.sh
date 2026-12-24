#!/usr/bin/env bash
# Mint the vault-toolbox reader token with the vault CLI only. Same values as `vtbx reader`.
# Usage: VAULT_TOKEN=<admin token> mint-reader.sh --addr URL [--ca FILE] --out FILE [--ttl 24h]
# Exit 2 usage or missing capability (nothing written), 1 a write failed, else 0. The token is never printed.
set -euo pipefail
cd "$(dirname "$0")/.."

NAME=vault-toolbox-reader
usage() { echo "mint-reader: $1" >&2; exit 2; }
addr='' ca='' out='' ttl=24h
while [ $# -gt 0 ]; do
  case $1 in
    --addr|--ca|--out|--ttl) [ $# -ge 2 ] || usage "$1 needs a value"
      case $1 in --addr) addr=$2;; --ca) ca=$2;; --out) out=$2;; --ttl) ttl=$2;; esac; shift 2;;
    *) usage "unknown argument $1";;
  esac
done
[ -n "$addr" ] || usage "--addr is required"
[ -n "$out" ] || usage "--out is required"
command -v vault >/dev/null || usage "the vault CLI is not on PATH"
[ -n "${VAULT_TOKEN:-}" ] || usage "VAULT_TOKEN is not set"
[[ $VAULT_TOKEN =~ [[:space:][:cntrl:]] ]] && usage "VAULT_TOKEN contains whitespace or control characters"
# Same range as vtbx: <n>h or <n>m, 10m to 768h.
[[ $ttl =~ ^([1-9][0-9]*)([hm])$ ]] || usage "invalid --ttl $ttl: use <n>h or <n>m, from 10m to 768h"
mins=${BASH_REMATCH[1]}; [ "${BASH_REMATCH[2]}" = h ] && mins=$((mins * 60))
[ "$mins" -ge 10 ] && [ "$mins" -le $((768 * 60)) ] || usage "invalid --ttl $ttl: use <n>h or <n>m, from 10m to 768h"

export VAULT_ADDR=$addr
[ -z "$ca" ] || export VAULT_CACERT=$ca
unset VAULT_SKIP_VERIFY

# Preflight, same paths as `vtbx reader`. The token travels in the environment, never in argv.
missing=0
check() { # path need ok-capability...
  local p=$1 need=$2; shift 2
  local caps err
  err=$(mktemp); trap 'rm -f "$err"' RETURN
  caps=$(vault write -field="$p" sys/capabilities-self paths="$p" 2>"$err") \
    || { echo "mint-reader: capabilities check for $p failed: $(cat "$err")" >&2; exit 2; }
  caps=${caps//[\[\]]/}
  case " $caps " in *" root "*) return;; esac
  for c in "$@"; do case " $caps " in *" $c "*) return;; esac; done
  echo "missing  $p: $need" >&2; missing=1
}
check "sys/policies/acl/$NAME" "create or update" create update
check "auth/token/roles/$NAME" "create or update" create update
check "auth/token/create/$NAME" "update" update
[ "$missing" = 0 ] || exit 2

done_steps=
step() { # name command...
  local n=$1; shift
  "$@" >/dev/null || { echo "failed at $n; done: ${done_steps:-nothing}; the steps are idempotent, run again" >&2; exit 1; }
  done_steps=${done_steps:+$done_steps, }$n
}
step policy vault policy write "$NAME" "policy/$NAME.hcl"
step role vault write "auth/token/roles/$NAME" allowed_policies="$NAME" orphan=true renewable=false \
  token_explicit_max_ttl="$ttl" token_no_default_policy=true

# Private temp file in the same folder (unpredictable name), then rename: an existing file or symlink at $out is replaced, never written through.
dir=$(dirname "$out"); [ -d "$dir" ] || { mkdir -p "$dir" && chmod 700 "$dir"; }
tmp=$(umask 077; mktemp "$dir/.reader-token.XXXXXX")
trap 'rm -f "$tmp"' EXIT
if vault token create -role="$NAME" -ttl="$ttl" -field=token > "$tmp" && mv -f "$tmp" "$out"; then :; else
  echo "failed at mint; done: $done_steps; the token is lost or unwritten, run again" >&2; exit 1
fi
echo "reader token: ttl $ttl, policy $NAME, written to $out (0600)"
