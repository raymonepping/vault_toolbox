# vault-toolbox-reader: the only rights vtbx needs. Read only.
path "sys/license/status" {
  capabilities = ["read"]
}

path "sys/mounts" {
  capabilities = ["read"]
}

path "sys/auth" {
  capabilities = ["read"]
}

path "sys/internal/counters/activity" {
  capabilities = ["read"]
}

path "sys/internal/counters/config" {
  capabilities = ["read"]
}

path "auth/token/lookup-self" {
  capabilities = ["read"]
}
