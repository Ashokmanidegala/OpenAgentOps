import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Built assets are served by the Mastra server under /ui (see
// src/mastra/ui/routes.ts), hence base '/ui/'. In dev, `vite` serves the
// app on :5173 and proxies API calls to the Mastra server on :4111.
export default defineConfig({
  plugins: [react()],
  base: '/ui/',
  server: {
    port: 5173,
    proxy: {
      '/ui/api': { target: 'http://localhost:4111', changeOrigin: true },
    },
  },
})
