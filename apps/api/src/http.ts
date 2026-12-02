import type { IncomingMessage, ServerResponse } from 'node:http'

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly headers?: Record<string, string>

  constructor(status: number, message: string, code = 'api_error', headers?: Record<string, string>) {
    super(message)
    this.status = status
    this.code = code
    this.headers = headers
  }
}

export function applyApiHeaders(response: ServerResponse, requestId?: string) {
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Referrer-Policy', 'same-origin')
  if (requestId) response.setHeader('X-Request-Id', requestId)
}

export function sendJson(response: ServerResponse, status: number, payload: unknown, headers?: Record<string, string>) {
  if (headers) {
    for (const [name, value] of Object.entries(headers)) response.setHeader(name, value)
  }
  response.statusCode = status
  response.end(JSON.stringify(payload))
}

export function methodNotAllowed(response: ServerResponse, allowed: string[]) {
  const allow = allowed.join(', ')
  sendJson(response, 405, { error: `Use ${allow}`, code: 'method_not_allowed' }, { Allow: allow })
}

export function isLoopbackAddress(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

export function clientIp(request: IncomingMessage): string {
  const forwarded = request.headers['x-forwarded-for']
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim()
  }
  return request.socket.remoteAddress ?? 'unknown'
}

export function enforceSameOrigin(request: IncomingMessage) {
  const origin = request.headers.origin
  if (!origin) return
  const forwardedHost = request.headers['x-forwarded-host']
  const hostHeader = typeof forwardedHost === 'string' && forwardedHost.trim()
    ? forwardedHost.split(',')[0].trim()
    : request.headers.host
  if (!hostHeader) throw new ApiError(403, 'Missing host header for origin validation', 'forbidden_origin')
  if (origin !== `http://${hostHeader}` && origin !== `https://${hostHeader}`) {
    throw new ApiError(403, 'Cross-origin requests are not permitted', 'forbidden_origin')
  }
}

export async function readRawBody(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk as Buffer
    total += buffer.length
    if (total > maxBytes) {
      throw new ApiError(413, `Request exceeds ${maxBytes} byte limit`, 'payload_too_large')
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

export async function readJsonBody<T = Record<string, unknown>>(request: IncomingMessage, maxBytes: number): Promise<T> {
  const raw = await readRawBody(request, maxBytes)
  if (!raw.length) return {} as T
  try {
    const parsed = JSON.parse(raw.toString('utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ApiError(400, 'Request body must be a JSON object', 'invalid_json')
    }
    return parsed as T
  } catch (cause) {
    if (cause instanceof ApiError) throw cause
    throw new ApiError(400, 'Send a valid JSON request', 'invalid_json')
  }
}

export class RateLimiter {
  private readonly buckets = new Map<string, number[]>()
  private readonly windowMs: number
  private readonly maxRequests: number

  constructor(windowMs: number, maxRequests: number) {
    this.windowMs = windowMs
    this.maxRequests = maxRequests
  }

  check(key: string, now = Date.now()): { allowed: boolean; remaining: number; retryAfterSec: number } {
    const cutoff = now - this.windowMs
    const recent = (this.buckets.get(key) ?? []).filter(ts => ts > cutoff)
    if (recent.length >= this.maxRequests) {
      this.buckets.set(key, recent)
      const oldest = recent[0] ?? now
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000))
      return { allowed: false, remaining: 0, retryAfterSec }
    }
    recent.push(now)
    this.buckets.set(key, recent)
    if (this.buckets.size > 4096) {
      for (const [bucketKey, timestamps] of this.buckets) {
        if (!timestamps.some(ts => ts > cutoff)) this.buckets.delete(bucketKey)
      }
    }
    return { allowed: true, remaining: this.maxRequests - recent.length, retryAfterSec: 0 }
  }
}
