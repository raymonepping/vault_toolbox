<script setup lang="ts">
import { KeyRound } from '@lucide/vue'
import type { Target } from '~/composables/useApi'

// The API never exposes the token file path, so the fix names where it is set instead.
defineProps<{ target: Target }>()
</script>

<template>
  <aside class="vg-glass token-fix" aria-labelledby="token-fix-title" data-testid="token-fix">
    <h3 id="token-fix-title" class="token-fix__title">
      <KeyRound class="token-fix__icon" aria-hidden="true" />The token file for {{ target.label }} is missing
    </h3>
    <slot>
      <p>Doctor still runs the checks that need no token: reachability, mode, version, seal and clock.
        Token, licence, mounts and auth methods are skipped.</p>
    </slot>
    <p>Mint a reader token into the <code>token_file</code> that <code>config/targets.json</code> sets for
      <code>{{ target.id }}</code>, then run again:</p>
    <pre class="token-fix__cmd" tabindex="0"><code>vault policy write vault-toolbox-reader policy/vault-toolbox-reader.hcl
(umask 077; vault token create -policy=vault-toolbox-reader -ttl=24h -field=token &gt; &lt;token_file&gt;)
chmod 600 &lt;token_file&gt;</code></pre>
    <p class="token-fix__more">Run these with a token that may write policies, against the cluster the reader should see. See docs/usage.md, Mint a reader token.</p>
  </aside>
</template>

<style scoped>
.token-fix {
  padding: 14px 18px;
  border-color: color-mix(in srgb, var(--vg-hue-amber) 45%, transparent);
  color: var(--vg-text-primary); font-size: 13px;
}
.token-fix p { margin: 6px 0 0; max-width: 78ch; }
.token-fix__title { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 14px; font-weight: 700; color: var(--vg-governance); }
.token-fix__icon { width: 16px; height: 16px; }
.token-fix code { font-family: var(--font-mono); font-size: 12px; }
.token-fix__cmd {
  margin: 10px 0 0; padding: 10px 12px; border-radius: 8px; overflow-x: auto;
  background: var(--vg-bg-shell); box-shadow: inset 0 0 0 1px var(--vg-border-subtle);
}
.token-fix__cmd code { font-size: 12px; color: var(--vg-text-primary); white-space: pre; }
.token-fix__more { color: var(--vg-text-secondary); font-size: 12.5px; }
</style>
