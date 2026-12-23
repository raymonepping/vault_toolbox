<script setup lang="ts">
import { Archive, ChartColumn, HeartPulse, LogOut, Toolbox, Users } from '@lucide/vue'
import { isApiFailure, useApi } from '~/composables/useApi'

const route = useRoute()
const title = computed(() => (route.meta.title as string | undefined) ?? 'vault_toolbox')
useHead({ title: () => `${title.value} | vault_toolbox` })

const NAV = [
  { to: '/health', label: 'Health', icon: HeartPulse },
  { to: '/clients', label: 'Clients', icon: Users },
  { to: '/consumption', label: 'Consumption', icon: ChartColumn },
  { to: '/saved', label: 'Saved', icon: Archive },
]

const { message: toast, tone: toastTone, show } = useToast()
const version = ref('')
onMounted(async () => {
  // Screens that call nothing on load (Consumption) would otherwise stay open until their first Run.
  try {
    if (!(await useApi().session()).signed_in) await navigateTo({ path: '/login', query: { next: route.fullPath } })
  } catch { /* the screens report a dead API themselves */ }
  try { version.value = (await useApi().health()).version } catch { /* as above */ }
})
async function signOut() {
  try {
    await useApi().signOut()
  } catch (e) {
    // 401 means already signed out; any other failure keeps the user here and says why.
    if (!(isApiFailure(e) && e.kind === 'unauthorized')) return show(`Sign out failed: ${isApiFailure(e) ? e.message : String(e)}`, 'error')
  }
  await navigateTo('/login')
}
</script>

<template>
  <div class="vg-shell">
    <a class="skip-link" href="#main-content">Skip to content</a>
    <div class="vg-sidebar">
      <div class="sidebar-inner">
        <div class="sidebar-brand">
          <Toolbox class="brand-icon" aria-hidden="true" />
          <span class="brand-name">vault_toolbox</span>
        </div>
        <nav class="sidebar-nav" aria-label="Main">
          <NuxtLink v-for="item in NAV" :key="item.to" :to="item.to" class="nav-item" active-class="active">
            <span class="nav-icon"><component :is="item.icon" aria-hidden="true" /></span>
            <span class="nav-label">{{ item.label }}</span>
          </NuxtLink>
        </nav>
        <div v-if="version" class="sidebar-footer" data-testid="version">Version {{ version }}</div>
      </div>
    </div>

    <div class="vg-main">
      <header class="vg-topbar">
        <div class="topbar-left">
          <h1 class="page-title">{{ title }}</h1>
        </div>
        <!-- Each screen teleports its own target picker and Run button in here. -->
        <div id="topbar-actions" class="topbar-right" />
        <button type="button" class="secondary-button signout" @click="signOut">
          <LogOut class="icon" aria-hidden="true" /><span class="signout-text">Sign out</span>
        </button>
      </header>
      <main id="main-content" class="vg-content" tabindex="-1">
        <slot />
      </main>
      <!-- Always rendered and never display:none, so the live region exists before its text changes; empty, it is only hidden visually. -->
      <p class="vg-glass toast" :class="{ 'toast--on': toast, 'toast--error': toastTone === 'error' }" role="status" aria-live="polite" data-testid="toast">{{ toast }}</p>
    </div>
  </div>
</template>

<style scoped src="../assets/css/shell.css"></style>
<style scoped>
/* Narrow topbar: icon only, like Save; the word stays for screen readers. */
.icon { width: 14px; height: 14px; }
/* Below 900px Sign out stays beside the title and the screen's controls take the next row. */
@media (max-width: 900px) { .signout { order: 1; } .topbar-right { order: 2; } }
@media (max-width: 640px) { .signout-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; } }
.toast { position: fixed; right: 20px; bottom: 20px; z-index: 30; margin: 0; max-width: min(420px, calc(100vw - 40px)); padding: 10px 14px; border-radius: 10px; font-size: 13px; font-weight: 600; color: var(--vg-healthy); overflow-wrap: anywhere; }
.toast--error { color: var(--vg-critical); }
.toast:not(.toast--on) { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
@media (max-width: 900px) { .toast { bottom: 84px; } }
</style>
