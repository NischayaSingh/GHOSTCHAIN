import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, after } from 'node:test'
import { createGhostchainServer } from '../apps/api/src/server.ts'

after(async () => {
  const curve = (globalThis as { curve_bn128?: { terminate?: () => Promise<void> } }).curve_bn128
  await curve?.terminate?.()
})

async function startTestServer(overrides: Parameters<typeof createGhostchainServer>[0] = {}) {
  const { server, context } = createGhostchainServer({
    logLevel: 'silent',
    ...overrides,
  })
  await context.store.init()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert(address && typeof address !== 'string')
  const baseUrl = `http://127.0.0.1:${address.port}`
  const close = () => new Promise<void>((resolve, reject) => {
    server.close(err => err ? reject(err) : resolve())
    server.closeAllConnections()
  })
  return { server, context, baseUrl, close }
}

test('backend exposes health, protocol, and filtered benchmarks', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ghostchain-test-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const srv = await startTestServer({ dataDir })
  t.after(srv.close)

  const healthRes = await fetch(`${srv.baseUrl}/api/health`)
  assert.equal(healthRes.status, 200)
  const health = await healthRes.json() as { status: string; kzg: string; persistence: string }
  assert.equal(health.status, 'ok')
  assert.equal(health.kzg, 'ready')
  assert.equal(health.persistence, 'disk')

  const protocolRes = await fetch(`${srv.baseUrl}/api/protocol`)
  assert.equal(protocolRes.status, 200)
  const protocol = await protocolRes.json() as { k: number; width: number; cells: number }
  assert.equal(protocol.k, 64)
  assert.equal(protocol.width, 128)
  assert.equal(protocol.cells, 16384)

  const benchRes = await fetch(`${srv.baseUrl}/api/benchmarks?profile=${encodeURIComponent('Combined stress')}&strategy=adaptive`)
  assert.equal(benchRes.status, 200)
  const bench = await benchRes.json() as { rows: Array<{ profile: string; strategy: string }> }
  assert(bench.rows.length > 0)
  assert(bench.rows.every(row => row.profile === 'Combined stress' && row.strategy === 'adaptive'))
})

test('simulation sessions persist across restarts and support tick, custom publish, audit, and sampling', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ghostchain-persist-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))

  const srv1 = await startTestServer({ dataDir })

  const createRes = await fetch(`${srv1.baseUrl}/api/sim/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'test-session-1', seed: 20261120 }),
  })
  assert.equal(createRes.status, 201)
  const created = await createRes.json() as { session: { id: string; round: number; height: number } }
  assert.equal(created.session.id, 'test-session-1')
  assert.equal(created.session.round, 1)
  assert.equal(created.session.height, 1)

  const tickRes = await fetch(`${srv1.baseUrl}/api/sim/sessions/test-session-1/tick`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ controls: { faults: 0, withholding: 0, latency: 0 } }),
  })
  assert.equal(tickRes.status, 200)
  const ticked = await tickRes.json() as { session: { round: number; latest: { byteVerified: boolean } } }
  assert.equal(ticked.session.round, 2)
  assert.equal(ticked.session.latest.byteVerified, true)

  const publishRes = await fetch(`${srv1.baseUrl}/api/sim/sessions/test-session-1/publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Hello persistent GHOSTCHAIN backend!', controls: { faults: 0, withholding: 0, latency: 0 } }),
  })
  assert.equal(publishRes.status, 200)
  const published = await publishRes.json() as { session: { height: number; sourceBytes?: number; latest: { byteVerified: boolean } } }
  assert.equal(published.session.height, 2)
  assert.equal(published.session.sourceBytes, 36)
  assert.equal(published.session.latest.byteVerified, true)

  const auditRes = await fetch(`${srv1.baseUrl}/api/sim/sessions/test-session-1/audit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(auditRes.status, 200)
  const audited = await auditRes.json() as { session: { audits: unknown[] } }
  assert(audited.session.audits.length > 0)

  await srv1.close()

  // Restart a brand-new server instance pointing at the same dataDir.
  const srv2 = await startTestServer({ dataDir })
  t.after(srv2.close)

  const listRes = await fetch(`${srv2.baseUrl}/api/sim/sessions`)
  assert.equal(listRes.status, 200)
  const listed = await listRes.json() as { sessions: Array<{ id: string }> }
  assert(listed.sessions.some(s => s.id === 'test-session-1'))

  const sampleOkRes = await fetch(`${srv2.baseUrl}/api/sim/sessions/test-session-1/sample`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ count: 16, rounds: 1, tamper: false }),
  })
  assert.equal(sampleOkRes.status, 200)
  const sampleOk = await sampleOkRes.json() as { sample: { samples: Array<{ state: string }>; confidence: number } }
  assert.equal(sampleOk.sample.samples.length, 16)
  assert(sampleOk.sample.samples.every(item => item.state === 'verified'))
  assert(sampleOk.sample.confidence > 0.98)

  const sampleTamperRes = await fetch(`${srv2.baseUrl}/api/sim/sessions/test-session-1/sample`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ count: 16, rounds: 1, tamper: true }),
  })
  assert.equal(sampleTamperRes.status, 200)
  const sampleTamper = await sampleTamperRes.json() as { sample: { samples: Array<{ state: string }>; confidence: number } }
  assert(sampleTamper.sample.samples.some(item => item.state === 'invalid'))
  assert.equal(sampleTamper.sample.confidence, 0)

  const delRes = await fetch(`${srv2.baseUrl}/api/sim/sessions/test-session-1`, { method: 'DELETE' })
  assert.equal(delRes.status, 200)
  const afterDel = await fetch(`${srv2.baseUrl}/api/sim/sessions/test-session-1`)
  assert.equal(afterDel.status, 404)
})

test('server-side KZG and ZK verification endpoints validate honest and tampered inputs', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ghostchain-verify-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const srv = await startTestServer({ dataDir })
  t.after(srv.close)

  const createdRes = await fetch(`${srv.baseUrl}/api/sim/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ controls: { faults: 0, withholding: 0, latency: 0 } }),
  })
  const created = await createdRes.json() as { session: { id: string } }

  const openingsRes = await fetch(`${srv.baseUrl}/api/sim/sessions/${created.session.id}/openings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ indices: [0, 129, 4096], fixture: true }),
  })
  assert.equal(openingsRes.status, 200)
  const packet = await openingsRes.json() as { commitments: string[]; openings: Array<{ index: number; data: string; sibling: string; proof: string }> }

  const kzgOk = await fetch(`${srv.baseUrl}/api/verify/kzg`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ commitments: packet.commitments, openings: packet.openings }),
  })
  assert.equal(kzgOk.status, 200)
  assert.deepEqual((await kzgOk.json() as { accepted: boolean[]; allValid: boolean }).allValid, true)

  const tamperedOpening = {
    ...packet.openings[0],
    data: packet.openings[0].data.slice(0, 2) + (packet.openings[0].data.slice(2, 4) === 'ff' ? '00' : 'ff') + packet.openings[0].data.slice(4),
  }
  const kzgBad = await fetch(`${srv.baseUrl}/api/verify/kzg`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ commitments: packet.commitments, openings: [tamperedOpening, packet.openings[1]] }),
  })
  assert.equal(kzgBad.status, 200)
  assert.deepEqual((await kzgBad.json() as { accepted: boolean[] }).accepted, [false, true])

  const zkOk = await fetch(`${srv.baseUrl}/api/verify/zk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tamper: false }),
  })
  assert.equal(zkOk.status, 200)
  assert.equal((await zkOk.json() as { accepted: boolean }).accepted, true)

  const zkBad = await fetch(`${srv.baseUrl}/api/verify/zk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tamper: true }),
  })
  assert.equal(zkBad.status, 200)
  assert.equal((await zkBad.json() as { accepted: boolean }).accepted, false)
})

test('backend enforces same-origin, rate limiting, and safe static serving', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ghostchain-sec-'))
  const dataDir = join(root, 'data')
  const distDir = join(root, 'dist')
  mkdirSync(distDir, { recursive: true })
  writeFileSync(join(distDir, 'index.html'), '<!doctype html><html><body>ok</body></html>')
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const srv = await startTestServer({
    dataDir,
    distDir,
    rateLimitMax: 2,
    rateLimitWindowMs: 60_000,
  })
  t.after(srv.close)

  const staticRes = await fetch(`${srv.baseUrl}/`)
  assert.equal(staticRes.status, 200)
  assert.match(await staticRes.text(), /ok/)

  const crossOrigin = await fetch(`${srv.baseUrl}/api/sim/sessions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://evil.example',
    },
    body: JSON.stringify({}),
  })
  assert.equal(crossOrigin.status, 403)

  const badId = await fetch(`${srv.baseUrl}/api/sim/sessions/..%2Fsecret`)
  assert.equal(badId.status, 400)

  const first = await fetch(`${srv.baseUrl}/api/verify/zk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(first.status, 200)

  const second = await fetch(`${srv.baseUrl}/api/verify/zk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(second.status, 200)

  const limited = await fetch(`${srv.baseUrl}/api/verify/zk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(limited.status, 429)
  assert(limited.headers.get('retry-after'))
})
