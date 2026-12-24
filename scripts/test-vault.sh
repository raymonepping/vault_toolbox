#!/usr/bin/env bash
# Disposable one-node Vault Enterprise for make e2e. Container vtbx-vault on 127.0.0.1:18870.
# Usage: test-vault.sh up|down|status. Exit 2 usage or input error, 1 failure, else 0.
# The licence is read from LICENSE_ENV (default .env) and never printed.
set -euo pipefail
cd "$(dirname "$0")/.."

NAME=vtbx-vault
IMAGE=hashicorp/vault-enterprise:2.2.2-ent
PORT=18870
ROOT_FILE=.secrets/test-vault-root
CA=.build/test-vault/ca.pem
LICENSE_ENV=${LICENSE_ENV:-.env}

up() {
  local arch
  arch=$(podman image inspect "$IMAGE" --format '{{.Architecture}}' 2>/dev/null) || {
    echo "test-vault: image $IMAGE is not pulled" >&2; exit 2; }
  [ "$arch" = arm64 ] || { echo "test-vault: image $IMAGE is $arch, need arm64" >&2; exit 2; }
  [ -r "$LICENSE_ENV" ] || { echo "VAULT_LICENSE not found in $LICENSE_ENV; set LICENSE_ENV=path/to/.env" >&2; exit 2; }
  VAULT_LICENSE=$(sed -n 's/^\(export \)\{0,1\}VAULT_LICENSE=//p' "$LICENSE_ENV" | head -1 | sed "s/^[\"']//; s/[\"']\$//")
  if [ -z "$VAULT_LICENSE" ]; then
    echo "VAULT_LICENSE not found in $LICENSE_ENV; set LICENSE_ENV=path/to/.env" >&2; exit 2
  fi
  export VAULT_LICENSE
  if podman container exists "$NAME"; then
    echo "test-vault: $NAME already exists; run test-vault.sh down first" >&2; exit 2
  fi
  mkdir -p .secrets .build/test-vault
  chmod 700 .secrets
  (umask 077; uuidgen | tr '[:upper:]' '[:lower:]' > "$ROOT_FILE")
  local root
  root=$(cat "$ROOT_FILE")
  # -e VAULT_LICENSE with no value copies it from this process, so it is not in any ps line.
  # Same for the dev root: VAULT_DEV_ROOT_TOKEN_ID, exported for this one command only.
  VAULT_DEV_ROOT_TOKEN_ID=$root podman run -d --name "$NAME" -p "127.0.0.1:$PORT:8200" \
    -e VAULT_LICENSE -e VAULT_DEV_ROOT_TOKEN_ID \
    "$IMAGE" vault server -dev -dev-tls -dev-listen-address=0.0.0.0:8200 >/dev/null
  # Dev TLS writes vault-ca.pem into a /tmp/vault-tls<random>/ directory in the container.
  local path=""
  for _ in $(seq 1 30); do
    path=$(podman exec "$NAME" sh -c 'ls /tmp/vault-tls*/vault-ca.pem 2>/dev/null | head -1' 2>/dev/null || true)
    [ -n "$path" ] && break
    sleep 1
  done
  [ -n "$path" ] || { echo "test-vault: dev CA not found in $NAME" >&2; exit 1; }
  podman cp "$NAME:$path" "$CA"
  for _ in $(seq 1 60); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' --cacert "$CA" "https://127.0.0.1:$PORT/v1/sys/health" || true)" = 200 ] && {
      echo "test-vault: $NAME up on https://127.0.0.1:$PORT (CA $CA, root token in $ROOT_FILE)"; return; }
    sleep 1
  done
  echo "test-vault: $NAME not healthy after 60 s (podman logs $NAME)" >&2; exit 1
}

down() {
  podman rm -f "$NAME" >/dev/null 2>&1 || true
  rm -f "$ROOT_FILE"
  rm -rf .build/test-vault
  echo "test-vault: $NAME removed"
}

status() {
  local s
  s=$(podman ps -a --filter "name=^$NAME\$" --format '{{.Status}}')
  echo "test-vault: $NAME ${s:-absent}"
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  status) status ;;
  *) echo "usage: test-vault.sh up|down|status" >&2; exit 2 ;;
esac
