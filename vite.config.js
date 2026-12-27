import { defineConfig } from 'vite'
import { setup } from './scripts/data.mjs'
export default defineConfig({
  server: { fs: { deny: ['**/local/**', '**/.env*', '**/.git/**'] } },
  plugins: [{ name: 'rail', configureServer: setup, configurePreviewServer: setup }],
})
