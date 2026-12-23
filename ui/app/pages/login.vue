<script setup lang="ts">
import { Toolbox } from '@lucide/vue'
import { isApiFailure, useApi } from '~/composables/useApi'

// The sign-in screen: no rail, one ink hero, the key form. Any 401 elsewhere lands here with ?next=.
definePageMeta({ layout: false })
useHead({ title: 'Sign in | vault_toolbox' })

const route = useRoute()
// Only a path inside this app; anything else (another site, //host, /\host) goes to Health.
const next = computed(() => {
  const n = route.query.next
  return typeof n === 'string' && /^\/(?![/\\])/.test(n) && !n.startsWith('/login') ? n : '/health'
})

const key = ref('')
const error = ref('')
const busy = ref(false)
const input = ref<HTMLInputElement>()

onMounted(async () => {
  input.value?.focus()
  try { if ((await useApi().session()).signed_in) await navigateTo(next.value, { replace: true }) } catch { /* the form reports a dead API on submit */ }
})

async function submit() {
  if (busy.value) return
  error.value = key.value.trim() ? '' : 'Paste the sign-in key first.'
  if (error.value) { input.value?.focus(); return }
  busy.value = true
  try {
    await useApi().signIn(key.value.trim())
    await navigateTo(next.value, { replace: true })
  } catch (e) {
    error.value = isApiFailure(e) && e.kind === 'unauthorized'
      ? 'That key does not match .secrets/serve-token. Copy it again and paste the whole line.'
      : isApiFailure(e) ? e.message : String(e)
    input.value?.focus()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="login">
    <div class="login__brand">
      <Toolbox class="login__brand-icon" aria-hidden="true" />
      <span>vault_toolbox</span>
    </div>
    <section class="vg-hero login__hero" aria-labelledby="login-title">
      <h1 id="login-title" class="login__title">Sign in to vault_toolbox.</h1>
      <p class="login__detail">This local API answers only a browser that holds this machine's sign-in key.</p>
    </section>
    <form class="vg-glass login__form" novalidate @submit.prevent="submit">
      <div class="form-field login__field">
        <label for="signin-key">Sign-in key</label>
        <input
          id="signin-key" ref="input" v-model="key" type="password" autocomplete="off" spellcheck="false"
          aria-describedby="signin-help signin-error" :aria-invalid="!!error"
        >
        <span id="signin-error" class="login__error" role="alert" data-testid="login-error">{{ error }}</span>
        <p id="signin-help" class="login__help">
          The key is in <code>.secrets/serve-token</code> in the toolbox folder.
          <code>make open</code> copies it to your clipboard and opens this page. Do not let the browser save it as a password.
        </p>
      </div>
      <button type="submit" class="primary-button login__submit" :disabled="busy">Sign in</button>
    </form>
    <p class="login__note">A sign-in lasts 12 hours. Restarting vtbx serve signs every browser out.</p>
  </main>
</template>

<style scoped>
.login {
  width: min(440px, calc(100% - 32px));
  margin: 0 auto;
  padding: clamp(32px, 14vh, 140px) 0 48px;
  display: flex; flex-direction: column; gap: 14px;
}
.login__brand {
  display: flex; align-items: center; gap: 10px; margin: 0 0 6px 4px;
  font-size: 18px; font-weight: 800; letter-spacing: -0.03em; color: var(--vg-text-primary);
}
.login__brand-icon { width: 20px; height: 20px; color: var(--vg-action-primary); }
.login__hero { padding: 24px 26px; }
.login__title { margin: 0; font-size: 26px; font-weight: 750; line-height: 1.2; letter-spacing: -0.025em; color: var(--vg-text-primary); }
.login__detail { margin: 8px 0 0; font-size: 13.5px; color: var(--vg-text-secondary); }
.login__form { padding: 22px 24px; }
.login__field { margin-bottom: 16px; font-size: 13px; color: var(--vg-text-primary); }
.login__field input { font-family: var(--font-mono); font-size: 14px; padding: 10px 12px; }
.login__field input:focus-visible { outline: 2px solid var(--vg-focus); outline-offset: 1px; }
.login__error { font-weight: 600; font-size: 12.5px; color: var(--vg-critical); overflow-wrap: anywhere; }
/* Empty, the live region stays in the accessibility tree (so the first error is announced) but takes no space. */
.login__error:empty { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.login__help { margin: 2px 0 0; font-weight: 400; font-size: 12.5px; line-height: 1.6; color: var(--vg-text-secondary); }
.login__help code { font-family: var(--font-mono); font-size: 12px; color: var(--vg-text-primary); white-space: nowrap; }
.login__submit { width: 100%; justify-content: center; }
.login__note { margin: 0 4px; font-size: 12.5px; color: var(--vg-text-secondary); }

@media (max-width: 640px) {
  .login { padding-top: 28px; }
  .login__hero { padding: 20px; }
  .login__title { font-size: 21px; }
  .login__form { padding: 18px; }
}
</style>
