import type { IncomingMessage, ServerResponse } from 'node:http'

/** Lightweight deployment/readiness check for GET /api/health. */
export default function handler(request: IncomingMessage, response: ServerResponse) {
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('X-Content-Type-Options', 'nosniff')

  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET')
    response.statusCode = 405
    response.end(JSON.stringify({ error: 'Use GET' }))
    return
  }

  response.statusCode = 200
  response.end(JSON.stringify({ status: 'ok', service: 'ghostchain-api' }))
}
