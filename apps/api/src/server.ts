import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BackendConfig } from './config.ts'
import { createApiContext, createApiRouter } from './router.ts'

const mimeTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.mp4': 'video/mp4',
  '.pdf': 'application/pdf',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.txt': 'text/plain; charset=utf-8',
}

async function serveStatic(distDir: string, request: IncomingMessage, response: ServerResponse) {
  const method = (request.method ?? 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') {
    response.statusCode = 405
    response.setHeader('Allow', 'GET, HEAD')
    response.end('Method Not Allowed')
    return
  }

  const url = new URL(request.url ?? '/', `http://${request.headers.host || 'localhost'}`)
  let relPath = decodeURIComponent(url.pathname)
  if (relPath === '/' || relPath === '') relPath = '/index.html'
  else if (relPath.endsWith('/')) relPath += 'index.html'

  const candidate = resolve(distDir, '.' + relPath)
  const rootPrefix = distDir.endsWith(sep) ? distDir : distDir + sep
  if (candidate !== distDir && !candidate.startsWith(rootPrefix)) {
    response.statusCode = 403
    response.end('Forbidden')
    return
  }

  let target = candidate
  try {
    const info = await stat(target)
    if (info.isDirectory()) target = resolve(target, 'index.html')
  } catch {
    if (extname(relPath)) {
      response.statusCode = 404
      response.end('Not Found')
      return
    }
    target = resolve(distDir, 'index.html')
  }

  try {
    const body = await readFile(target)
    const ext = extname(target).toLowerCase()
    response.statusCode = 200
    response.setHeader('Content-Type', mimeTypes[ext] ?? 'application/octet-stream')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    if (relPath.startsWith('/assets/')) {
      response.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    } else {
      response.setHeader('Cache-Control', 'no-cache')
    }
    if (method === 'HEAD') response.end()
    else response.end(body)
  } catch {
    response.statusCode = 404
    response.end('Not Found')
  }
}

export function createGhostchainServer(overrides: Partial<BackendConfig> = {}) {
  const context = createApiContext(overrides)
  const handleApi = createApiRouter(context)
  const hasDist = existsSync(resolve(context.config.distDir, 'index.html'))

  const server: Server = createServer(async (request, response) => {
    const handled = await handleApi(request, response)
    if (handled) return

    if (hasDist) {
      await serveStatic(context.config.distDir, request, response)
      return
    }

    response.statusCode = 404
    response.setHeader('Content-Type', 'application/json; charset=utf-8')
    response.end(JSON.stringify({
      error: 'Frontend bundle not built. Run `npm run build` or use `npm run dev`.',
      code: 'not_found',
    }))
  })

  return { server, context }
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href

if (isEntrypoint) {
  const { server, context } = createGhostchainServer()
  await context.store.init()
  server.listen(context.config.port, context.config.host, () => {
    const addr = server.address()
    const port = addr && typeof addr !== 'string' ? addr.port : context.config.port
    context.logger.info('server.listening', {
      host: context.config.host,
      port,
      persistence: context.store.isPersistent ? 'disk' : 'memory',
      distBuilt: existsSync(resolve(context.config.distDir, 'index.html')),
    })
  })

  const shutdown = (signal: string) => {
    context.logger.info('server.shutdown', { signal })
    const curve = (globalThis as { curve_bn128?: { terminate?: () => Promise<void> } }).curve_bn128
    void curve?.terminate?.().catch(() => undefined)
    server.close(() => process.exit(0))
    server.closeIdleConnections()
    setTimeout(() => {
      server.closeAllConnections()
      process.exit(1)
    }, 5000).unref()
  }

  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}
