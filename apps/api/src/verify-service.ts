import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { unhex } from '@ghostchain/core/bytes'
import { WIDTH } from '@ghostchain/core/model'
import { groth16 } from 'snarkjs'
import { ApiError } from './http.ts'
import { verifyOpeningBatch } from './kzg.ts'
import { deserializeOpening } from './sim-service.ts'
import type { SerializedOpening } from './sim-service.ts'

export interface BenchmarkRow {
  profile: string
  faults: number
  strategy: 'adaptive' | 'static' | 'static4'
  recoveryPct: number
  storagePctPerNode: number
  samplePct: number
  cappedFinalityMs: number
  finalityMs: number | null
  completeSamplesPct: number
  redundancy: number
}

export async function verifyKzgRequest(body: Record<string, unknown>) {
  if (!Array.isArray(body.commitments) || body.commitments.length !== WIDTH ||
    !body.commitments.every(item => typeof item === 'string')) {
    throw new ApiError(400, `commitments must be an array of ${WIDTH} hex strings`, 'invalid_commitments')
  }
  if (!Array.isArray(body.openings) || body.openings.length < 1 || body.openings.length > 60) {
    throw new ApiError(400, 'openings must contain between 1 and 60 entries', 'invalid_openings')
  }

  let commitments: Uint8Array[]
  try {
    commitments = body.commitments.map(item => unhex(item))
  } catch {
    throw new ApiError(400, 'Invalid hexadecimal commitment', 'invalid_commitments')
  }

  const openings = body.openings.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new ApiError(400, 'Each opening must be an object', 'invalid_openings')
    }
    const candidate = entry as Record<string, unknown>
    if (typeof candidate.index !== 'number' || typeof candidate.data !== 'string' ||
      typeof candidate.sibling !== 'string' || typeof candidate.proof !== 'string') {
      throw new ApiError(400, 'Each opening requires index, data, sibling, and proof', 'invalid_openings')
    }
    return deserializeOpening(candidate as unknown as SerializedOpening)
  })

  const result = await verifyOpeningBatch(commitments, openings)
  return {
    accepted: result.accepted,
    allValid: result.accepted.every(Boolean),
    ms: Number(result.ms.toFixed(2)),
  }
}

export async function verifyZkRequest(body: Record<string, unknown>, publicDir: string) {
  const started = performance.now()
  const tamper = Boolean(body.tamper)

  const [defaultKey, defaultPublic, defaultProof] = await Promise.all([
    body.verificationKey ? Promise.resolve(body.verificationKey) : readFile(join(publicDir, 'zk', 'verification_key.json'), 'utf8').then(JSON.parse),
    body.publicSignals ? Promise.resolve(body.publicSignals) : readFile(join(publicDir, 'zk', 'public.json'), 'utf8').then(JSON.parse),
    body.proof ? Promise.resolve(body.proof) : readFile(join(publicDir, 'zk', 'proof.json'), 'utf8').then(JSON.parse),
  ])

  if (!Array.isArray(defaultPublic) || !defaultPublic.every(item => typeof item === 'string')) {
    throw new ApiError(400, 'publicSignals must be an array of strings', 'invalid_zk_input')
  }
  if (!defaultKey || typeof defaultKey !== 'object' || !defaultProof || typeof defaultProof !== 'object') {
    throw new ApiError(400, 'Invalid ZK verification payload', 'invalid_zk_input')
  }

  const signals = defaultPublic.slice()
  if (tamper && signals.length > 0) {
    signals[0] = (BigInt(signals[0]) + 1n).toString()
  }

  const accepted = await groth16.verify(defaultKey, signals, defaultProof)
  return {
    accepted,
    tampered: tamper,
    ms: Number((performance.now() - started).toFixed(2)),
  }
}

export async function loadBenchmarks(publicDir: string, profile?: string, strategy?: string) {
  const raw = await readFile(join(publicDir, 'results', 'sweep.json'), 'utf8')
  const parsed = JSON.parse(raw) as { config: Record<string, unknown>; rows: BenchmarkRow[] }
  let rows = parsed.rows
  if (profile) rows = rows.filter(row => row.profile === profile)
  if (strategy) rows = rows.filter(row => row.strategy === strategy)
  return {
    config: parsed.config,
    totalRows: parsed.rows.length,
    rows,
  }
}
