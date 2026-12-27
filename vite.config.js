import { defineConfig } from 'vite'

// Load the data service as a native Node module. Bundling it into every
// Vite config revision retains copies of the feed, models and route cache.
async function rail(server) {
  const backend = new URL('./scripts/data.mjs', import.meta.url)
  const { setup } = await import(backend.href)
  setup(server)
}

export default defineConfig({
  server: {
    fs: { deny: ['**/local/**', '**/.env*', '**/.git/**'] },
    watch: { ignored: ['**/local/**'] },
  },
  plugins: [{ name: 'rail', configureServer: rail, configurePreviewServer: rail }],
})
