import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

export default defineConfig({
  optimizeDeps: { exclude: ['kzg-wasm'] },
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: './',
  plugins: [{
    name: 'ghostchain-backend',
    async configureServer(server) {
      const { createApiRouter } = await import('../api/src/router.ts')
      const handleApi = createApiRouter()
      server.middlewares.use((req, res, next) => {
        void handleApi(req, res).then(handled => {
          if (!handled) next()
        }, next)
      })
    },
    async configurePreviewServer(server) {
      const { createApiRouter } = await import('../api/src/router.ts')
      const handleApi = createApiRouter()
      server.middlewares.use((req, res, next) => {
        void handleApi(req, res).then(handled => {
          if (!handled) next()
        }, next)
      })
    },
  }],
  build: { outDir: '../../dist', emptyOutDir: true },
  worker: { format: 'es' },
})
