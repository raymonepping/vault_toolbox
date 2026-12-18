import tailwindcss from '@tailwindcss/vite'

// A static SPA: `nuxt generate` writes .output/public, which `vtbx serve` serves on its own
// loopback port, so the browser only ever talks to the same origin's /api.
export default defineNuxtConfig({
  compatibilityDate: '2026-12-18',
  ssr: false,
  devtools: { enabled: false },
  telemetry: false,
  css: ['~/assets/css/main.css'],
  vite: { plugins: [tailwindcss()] },
  nitro: {
    preset: 'static',
    // Dev only (make ui-dev). Host and Origin pass through untouched; serve accepts this port's
    // loopback names only because make ui-dev starts it with --dev-ui-port 18861.
    devProxy: {
      '/api': { target: 'http://127.0.0.1:18860/api' },
    },
  },
  app: {
    head: {
      title: 'vault_toolbox',
      htmlAttrs: { lang: 'en' },
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        { name: 'color-scheme', content: 'light' },
        { name: 'description', content: 'Read-only health and licence-consumption checks for HashiCorp Vault' },
      ],
    },
  },
})
