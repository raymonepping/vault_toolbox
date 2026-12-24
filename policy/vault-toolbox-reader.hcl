# vault-toolbox-reader: the only rights vtbx needs. Read only: no path allows create, update, delete or list.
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

# Listing audit devices needs sudo next to read; neither enables, changes nor disables one.
path "sys/audit" {
  capabilities = ["read", "sudo"]
}

path "sys/storage/raft/autopilot/state" {
  capabilities = ["read"]
}
