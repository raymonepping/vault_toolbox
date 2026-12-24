# Sending your Vault client numbers

This page is for a Vault Enterprise operator who has been asked for their client numbers. You run two read commands, check the two files, and send them. Nobody gets access to your Vault.

## What you send

| File | Made by | Holds | Does not hold |
| --- | --- | --- | --- |
| `activity.json` | `vault read sys/internal/counters/activity` | Client counts per namespace, per auth or secrets mount, and per month: numbers, namespace paths and mount paths | Client ids, entity names, tokens, secrets, policies |
| `utilization.json` | `vault operator utilization` | The licence utilization bundle HashiCorp bills on: client counts for this month and last month, product version, your licence id and customer id, signed by Vault | Client ids, namespace or mount names, tokens, secrets |

If namespace or mount paths are confidential, say so before you send: the activity file names them. The bundle does not.

## 1. A token that can do this and nothing else

Run this once with an admin token, or ask your Vault admin to:

```bash
vault policy write client-numbers - <<'EOF'
path "sys/internal/counters/activity" { capabilities = ["read"] }
path "sys/utilization"                { capabilities = ["update"] }
EOF
export VAULT_TOKEN=$(vault token create -policy=client-numbers -no-default-policy -ttl=1h -field=token)
```

The token ends by itself after an hour; it has no default policy, so it cannot revoke itself (an admin can, with `vault token revoke`).

`sys/utilization` is an update because Vault saves a new snapshot when none was taken in the last 24 hours. That snapshot is the same one Vault would report anyway; it changes nothing else.

With namespaces, run both commands in the root namespace: they count every namespace below it.

## 2. The activity export

```bash
vault read -format=json sys/internal/counters/activity > activity.json
```

Without dates, Vault answers your current billing period, from its first month to this month. That is the period your licence is counted on.

For an earlier billing period, give its first and last day (`start_time=2025-06-01T00:00:00Z end_time=2026-05-31T23:59:59Z`). Keep the dates inside one billing period: a window that crosses the start of one makes Vault answer another period. The file always says which period Vault used; step 4 shows it.

## 3. The licence utilization bundle

```bash
vault operator utilization -output=utilization.json
```

Run it on the same day as step 2. Vault takes a new snapshot at most once a day (and one when it first starts), so a bundle can be older than the activity in the export. The comparison then reads low for this month, and the report says from when the snapshot is.

## 4. Check before you send

```bash
jq '.data | {start_time, end_time, total: .total.clients}' activity.json
jq '[.snapshot_records[].decoded_snapshot.timestamp]' utilization.json
```

The first prints the period and the total; the second the snapshot dates. Open both files if you want to see everything they hold: they are plain JSON.

## 5. Send

Send both files the way you send other internal documents (your file share, an encrypted mail). They contain no credentials.

## What you get back

One Markdown report, made with:

```bash
vtbx consumption count --file activity.json --utilization utilization.json --entitlement N
```

It gives the clients in the period, the comparison with your entitlement, the licence bundle's figures next to the export's months, the namespaces and mounts that use the most clients, and anything that does not add up. The report shows only the file names, not where they were on anyone's machine. Your licence and customer ids are not read into it.
