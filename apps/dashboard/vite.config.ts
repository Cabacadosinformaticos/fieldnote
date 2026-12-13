import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const traefik = 'http://127.0.0.1:8080'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    // The API's CSP allows fonts only from 'self', so small font subsets must not be inlined
    // as data: URIs. Other small assets keep Vite's default inlining.
    assetsInlineLimit: (file) => (/\.(woff2?|ttf|otf)$/.test(file) ? false : undefined),
  },
  server: {
    proxy: {
      '/api': { target: traefik, changeOrigin: true },
      '/media': { target: traefik, changeOrigin: true },
    },
  },
})
