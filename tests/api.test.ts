import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { test } from 'node:test'
import health from '../api/health.ts'

test('health endpoint reports readiness and rejects unsupported methods', async t => {
  const server = createServer((req, res) => void health(req, res))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())))

  const address = server.address()
  assert(address && typeof address !== 'string')
  const { port } = address

  async function call(method: string) {
    return new Promise<{ status?: number, headers: Record<string, string | string[] | undefined>, body: string }>((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port, path: '/api/health', method }, res => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', chunk => { body += chunk })
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
        res.on('error', reject)
      })
      req.on('error', reject)
      req.end()
    })
  }

  const ok = await call('GET')
  assert.equal(ok.status, 200)
  assert.equal(ok.headers['cache-control'], 'no-store')
  assert.deepEqual(JSON.parse(ok.body), { status: 'ok', service: 'ghostchain-api' })

  const denied = await call('POST')
  assert.equal(denied.status, 405)
  assert.equal(denied.headers.allow, 'GET')
})
