import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  BLOCK_BYTES,
  CELLS,
  COMMITMENT_BYTES,
  COORDINATE_BYTES,
  DEADLINE_MS,
  DEFAULT_CONTROLS,
  DEMO_BLOCKS,
  DIGEST_BYTES,
  HEADER_BYTES,
  K,
  NODE_COUNT,
  OPENING_BYTES,
  SHARD_BYTES,
  SHARD_RESPONSE_BYTES,
  WIDTH,
} from '@ghostchain/core/model'
import { assist, getAiConfiguration } from './assist-service.ts'
import { loadConfig } from './config.ts'
import type { BackendConfig } from './config.ts'
import {
  ApiError,
  applyApiHeaders,
  clientIp,
  enforceSameOrigin,
  methodNotAllowed,
  RateLimiter,
  readJsonBody,
  sendJson,
} from './http.ts'
import { getKzgContext } from './kzg.ts'
import { createLogger } from './logger.ts'
import type { Logger } from './logger.ts'
import { SimulationService } from './sim-service.ts'
import { SessionStore } from './store.ts'
import { loadBenchmarks, verifyKzgRequest, verifyZkRequest } from './verify-service.ts'

export interface ApiContext {
  config: BackendConfig
  logger: Logger
  store: SessionStore
  sim: SimulationService
  limiter: RateLimiter
  startedAt: number
}

export function createApiContext(overrides: Partial<BackendConfig> = {}): ApiContext {
  const config = { ...loadConfig(), ...overrides }
  const logger = createLogger(config.logLevel)
  const store = new SessionStore(config.dataDir)
  const sim = new SimulationService(store, config.publicDir)
  const limiter = new RateLimiter(config.rateLimitWindowMs, config.rateLimitMax)
  return {
    config,
    logger,
    store,
    sim,
    limiter,
    startedAt: Date.now(),
  }
}

export function createApiRouter(context: ApiContext = createApiContext()) {
  const { config, logger, store, sim, limiter, startedAt } = context

  function enforceRateLimit(request: IncomingMessage) {
    const status = limiter.check(clientIp(request))
    if (!status.allowed) {
      throw new ApiError(429, 'Too many requests. Please wait before retrying.', 'rate_limited', {
        'Retry-After': String(status.retryAfterSec),
      })
    }
  }

  return async function handleApi(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    const rawUrl = request.url ?? '/'
    const url = new URL(rawUrl, `http://${request.headers.host || 'localhost'}`)
    const pathname = url.pathname

    if (pathname !== '/api' && !pathname.startsWith('/api/')) {
      return false
    }

    const requestId = randomUUID().slice(0, 8)
    const started = performance.now()
    const method = (request.method ?? 'GET').toUpperCase()

    if (pathname === '/api/assist') {
      try {
        enforceRateLimit(request)
      } catch (cause) {
        applyApiHeaders(response, requestId)
        if (cause instanceof ApiError) {
          sendJson(response, cause.status, { error: cause.message, code: cause.code }, cause.headers)
        } else {
          sendJson(response, 429, { error: 'Too many requests' })
        }
        return true
      }
      await assist(request, response)
      logger.info('api.request', {
        requestId,
        method,
        path: pathname,
        status: response.statusCode,
        ms: Number((performance.now() - started).toFixed(1)),
      })
      return true
    }

    applyApiHeaders(response, requestId)

    try {
      if (method !== 'GET' && method !== 'HEAD') {
        enforceSameOrigin(request)
      }

      if (pathname === '/api/health') {
        if (method !== 'GET') {
          methodNotAllowed(response, ['GET'])
          return true
        }
        await store.init()
        const sessions = await store.list()
        const ai = getAiConfiguration()
        let kzgReady = true
        try {
          getKzgContext()
        } catch {
          kzgReady = false
        }

        sendJson(response, 200, {
          status: 'ok',
          service: 'ghostchain-api',
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
          kzg: kzgReady ? 'ready' : 'unavailable',
          persistence: store.isPersistent ? 'disk' : 'memory',
          sessions: sessions.length,
          ai: {
            provider: ai.provider,
            configured: ai.configured,
            allowRemote: ai.allowRemote,
          },
        })
        return true
      }

      if (pathname === '/api/protocol') {
        if (method !== 'GET') {
          methodNotAllowed(response, ['GET'])
          return true
        }
        sendJson(response, 200, {
          k: K,
          width: WIDTH,
          cells: CELLS,
          shardBytes: SHARD_BYTES,
          blockBytes: BLOCK_BYTES,
          nodeCount: NODE_COUNT,
          deadlineMs: DEADLINE_MS,
          commitmentBytes: COMMITMENT_BYTES,
          openingBytes: OPENING_BYTES,
          digestBytes: DIGEST_BYTES,
          headerBytes: HEADER_BYTES,
          coordinateBytes: COORDINATE_BYTES,
          shardResponseBytes: SHARD_RESPONSE_BYTES,
          demoBlocks: [...DEMO_BLOCKS],
          defaultControls: DEFAULT_CONTROLS,
        })
        return true
      }

      if (pathname === '/api/benchmarks') {
        if (method !== 'GET') {
          methodNotAllowed(response, ['GET'])
          return true
        }
        const profile = url.searchParams.get('profile') || undefined
        const strategy = url.searchParams.get('strategy') || undefined
        const data = await loadBenchmarks(config.publicDir, profile, strategy)
        sendJson(response, 200, data)
        return true
      }

      if (pathname === '/api/verify/kzg') {
        if (method !== 'POST') {
          methodNotAllowed(response, ['POST'])
          return true
        }
        enforceRateLimit(request)
        const body = await readJsonBody(request, config.maxBodyBytes)
        sendJson(response, 200, await verifyKzgRequest(body))
        return true
      }

      if (pathname === '/api/verify/zk') {
        if (method !== 'POST') {
          methodNotAllowed(response, ['POST'])
          return true
        }
        enforceRateLimit(request)
        const body = await readJsonBody(request, config.maxBodyBytes)
        sendJson(response, 200, await verifyZkRequest(body, config.publicDir))
        return true
      }

      if (pathname === '/api/sim/sessions') {
        if (method === 'GET') {
          sendJson(response, 200, { sessions: await sim.listSessions() })
          return true
        }
        if (method === 'POST') {
          const body = await readJsonBody(request, config.maxBodyBytes)
          const session = await sim.createSession(body)
          sendJson(response, 201, { session })
          return true
        }
        methodNotAllowed(response, ['GET', 'POST'])
        return true
      }

      const sessionMatch = /^\/api\/sim\/sessions\/([^/]+)(?:\/(tick|publish|audit|reset|openings|sample))?$/.exec(pathname)
      if (sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1])
        const action = sessionMatch[2]

        if (!action) {
          if (method === 'GET') {
            sendJson(response, 200, { session: await sim.getSession(sessionId) })
            return true
          }
          if (method === 'DELETE') {
            await sim.deleteSession(sessionId)
            sendJson(response, 200, { deleted: true, id: sessionId })
            return true
          }
          methodNotAllowed(response, ['GET', 'DELETE'])
          return true
        }

        if (method !== 'POST') {
          methodNotAllowed(response, ['POST'])
          return true
        }

        const body = await readJsonBody(request, config.maxBodyBytes)
        switch (action) {
          case 'tick':
            sendJson(response, 200, { session: await sim.tick(sessionId, body.controls) })
            return true
          case 'publish':
            if (body.payloadBase64 || body.text) enforceRateLimit(request)
            sendJson(response, 200, { session: await sim.publish(sessionId, body) })
            return true
          case 'audit':
            sendJson(response, 200, { session: await sim.audit(sessionId) })
            return true
          case 'reset':
            sendJson(response, 200, { session: await sim.reset(sessionId, body) })
            return true
          case 'openings': {
            const indices = Array.isArray(body.indices) ? body.indices as number[] : []
            const { packet } = await sim.openings(sessionId, indices, Boolean(body.fixture))
            sendJson(response, 200, packet)
            return true
          }
          case 'sample':
            enforceRateLimit(request)
            sendJson(response, 200, { sample: await sim.sample(sessionId, body) })
            return true
        }
      }

      sendJson(response, 404, { error: `Unknown API route: ${pathname}`, code: 'not_found' })
      return true
    } catch (cause) {
      if (cause instanceof ApiError) {
        sendJson(response, cause.status, { error: cause.message, code: cause.code }, cause.headers)
      } else {
        logger.error('api.error', {
          requestId,
          method,
          path: pathname,
          message: cause instanceof Error ? cause.message : String(cause),
        })
        sendJson(response, 500, { error: 'Internal server error', code: 'internal_error' })
      }
      return true
    } finally {
      logger.info('api.request', {
        requestId,
        method,
        path: pathname,
        status: response.statusCode,
        ms: Number((performance.now() - started).toFixed(1)),
      })
    }
  }
}
