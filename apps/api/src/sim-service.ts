import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runAudit } from '@ghostchain/core/audit'
import { hex, sameBytes, unhex } from '@ghostchain/core/bytes'
import { decodeProofBook, openShard } from '@ghostchain/core/commit'
import type { Opening, ProofBook } from '@ghostchain/core/commit'
import { detectionConfidence, sampleIndices, sessionBytes } from '@ghostchain/core/das'
import { ProductCode } from '@ghostchain/core/erasure'
import type { Shard } from '@ghostchain/core/erasure'
import { BLOCK_BYTES, CELLS, DEFAULT_CONTROLS, DEMO_BLOCKS, K, NODE_COUNT } from '@ghostchain/core/model'
import type { Controls } from '@ghostchain/core/model'
import { mix32, seededBytes } from '@ghostchain/core/random'
import { RedundancyController } from '@ghostchain/core/redundancy'
import { makeNetwork, place, summarize } from '@ghostchain/core/sim'
import type { Network, Placement } from '@ghostchain/core/sim'
import { ApiError } from './http.ts'
import { commitSquare, computeCommitmentId, ensureRowProofs, verifyOpeningBatch } from './kzg.ts'
import type { LazyCommittedSquare } from './kzg.ts'
import { isValidSessionId, SessionStore } from './store.ts'
import type { HistoryPoint, SessionRecord, Snapshot } from './store.ts'

interface MaterializedBlock {
  blockId: string
  data: Uint8Array
  shards: Shard[]
  book: ProofBook
  lazyCommitted?: LazyCommittedSquare
  sourceBytes?: number
  fixtureSeed?: number
}

export interface SerializedOpening {
  index: number
  data: string
  sibling: string
  proof: string
}

export interface SerializedOpeningPacket {
  height: number
  blockId: string
  commitments: string[]
  openings: SerializedOpening[]
}

export interface ServerSampleSession {
  height: number
  blockId: string
  seed: number
  samples: { index: number; state: 'verified' | 'missing' | 'invalid' }[]
  count: number
  rounds: number
  timings: number[]
  bytes: number
  share: number
  confidence: number
  tampered: boolean
}

export function validateControls(raw: unknown, fallback: Controls = DEFAULT_CONTROLS): Controls {
  if (raw === undefined) return { ...fallback }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(400, 'Controls must be an object', 'invalid_controls')
  }
  const input = raw as Record<string, unknown>
  const faults = input.faults ?? fallback.faults
  const withholding = input.withholding ?? fallback.withholding
  const latency = input.latency ?? fallback.latency

  if (typeof faults !== 'number' || !Number.isFinite(faults) || faults < 0 || faults > 60) {
    throw new ApiError(400, 'faults must be between 0 and 60', 'invalid_controls')
  }
  if (typeof withholding !== 'number' || !Number.isFinite(withholding) || withholding < 0 || withholding > 100) {
    throw new ApiError(400, 'withholding must be between 0 and 100', 'invalid_controls')
  }
  if (typeof latency !== 'number' || !Number.isFinite(latency) || latency < 0 || latency > 500) {
    throw new ApiError(400, 'latency must be between 0 and 500', 'invalid_controls')
  }
  return { faults: Math.round(faults), withholding: Math.round(withholding), latency: Math.round(latency) }
}

export function validateSeed(raw: unknown, fallback: number = DEMO_BLOCKS[0]): number {
  if (raw === undefined) return fallback
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0 || raw > 0xffffffff) {
    throw new ApiError(400, 'seed must be an integer from 0 to 4294967295', 'invalid_seed')
  }
  return raw
}

export class SimulationService {
  private readonly code = new ProductCode(K)
  private readonly blockCache = new Map<string, MaterializedBlock>()
  private readonly store: SessionStore
  private readonly publicDir: string

  constructor(store: SessionStore, publicDir: string) {
    this.store = store
    this.publicDir = publicDir
  }

  private cacheBlock(key: string, block: MaterializedBlock) {
    if (this.blockCache.size >= 16) {
      const oldest = this.blockCache.keys().next().value
      if (oldest) this.blockCache.delete(oldest)
    }
    this.blockCache.set(key, block)
  }

  private async loadFixtureBlock(height: number): Promise<MaterializedBlock> {
    const fixtureSeed = DEMO_BLOCKS[(height - 1) % DEMO_BLOCKS.length]
    const cacheKey = `fixture:${fixtureSeed}`
    const cached = this.blockCache.get(cacheKey)
    if (cached) return cached

    const filePath = join(this.publicDir, 'blocks', `${fixtureSeed}.bin`)
    const fileBuffer = await readFile(filePath)
    const arrayBuffer = fileBuffer.buffer.slice(fileBuffer.byteOffset, fileBuffer.byteOffset + fileBuffer.byteLength)
    const book = decodeProofBook(arrayBuffer, fixtureSeed)
    const data = seededBytes(BLOCK_BYTES, fixtureSeed)
    const shards = this.code.encode(data)
    const blockId = await computeCommitmentId(book.rows)
    const block: MaterializedBlock = { blockId, data, shards, book, fixtureSeed }
    this.cacheBlock(cacheKey, block)
    return block
  }

  private padPayload(payload: Uint8Array): Uint8Array {
    if (!payload.length || payload.length > BLOCK_BYTES - 4) {
      throw new ApiError(400, `Payload must be between 1 and ${BLOCK_BYTES - 4} bytes`, 'invalid_payload')
    }
    const padded = new Uint8Array(BLOCK_BYTES)
    new DataView(padded.buffer).setUint32(0, payload.length)
    padded.set(payload, 4)
    return padded
  }

  private async materializeCustomBlock(payload: Uint8Array): Promise<MaterializedBlock> {
    const data = this.padPayload(payload)
    const shards = this.code.encode(data)
    const lazyCommitted = await commitSquare(shards, 0)
    const blockId = await computeCommitmentId(lazyCommitted.book.rows)
    await this.store.saveCustomPayload(blockId, payload)
    const block: MaterializedBlock = {
      blockId,
      data,
      shards,
      book: lazyCommitted.book,
      lazyCommitted,
      sourceBytes: payload.length,
    }
    this.cacheBlock(`custom:${blockId}`, block)
    return block
  }

  private async resolveSessionBlock(record: SessionRecord): Promise<MaterializedBlock> {
    if (record.sourceBytes == null) {
      return this.loadFixtureBlock(record.height)
    }
    const cacheKey = `custom:${record.blockId}`
    const cached = this.blockCache.get(cacheKey)
    if (cached) return cached

    const payload = await this.store.loadCustomPayload(record.blockId)
    if (!payload) {
      throw new ApiError(404, 'Custom block artifact is no longer available', 'block_not_found')
    }
    const data = this.padPayload(payload)
    const shards = this.code.encode(data)
    const lazyCommitted = await commitSquare(shards, 0)
    const block: MaterializedBlock = {
      blockId: record.blockId,
      data,
      shards,
      book: lazyCommitted.book,
      lazyCommitted,
      sourceBytes: payload.length,
    }
    this.cacheBlock(cacheKey, block)
    return block
  }

  private replayNetwork(seed: number, round: number, controls: Controls, factor: number): {
    network: Network
    baseline: Placement
    placement: Placement
  } {
    const network = makeNetwork(mix32(seed ^ Math.imul(round, 0x85ebca6b)), controls)
    const baseline = place(network, 2)
    const placement = place(network, factor, true)
    return { network, baseline, placement }
  }

  private async executeTick(
    record: SessionRecord,
    block: MaterializedBlock,
    controls: Controls,
  ): Promise<SessionRecord> {
    const nextRound = record.round + 1
    const controller = RedundancyController.fromState(record.controller)
    const network = makeNetwork(mix32(record.seed ^ Math.imul(nextRound, 0x85ebca6b)), controls)
    const baseline = place(network, 2)
    const initial = place(network, controller.factor, false, false)
    const factor = controller.observe(initial.dropout, initial.timeout)
    const placement = place(network, factor, true)

    const decoded = placement.recovered
      ? this.code.reconstruct(block.shards.map((shard, index) => placement.mask[index] ? shard : undefined))
      : null
    const byteVerified = decoded !== null && sameBytes(decoded, block.data)

    const ledger = record.ledger.slice()
    let audits = record.audits.slice()
    if (nextRound % 4 === 0) {
      const events = await runAudit(nextRound, network.seed, network.nodes, placement.assigned, block.shards)
      for (const event of events) ledger[event.node] += event.change
      audits = [...events, ...audits].slice(0, 96)
    }

    const latest: Snapshot = {
      seed: record.seed,
      height: record.height,
      round: nextRound,
      controls,
      blockId: block.blockId,
      ...(block.sourceBytes != null ? { sourceBytes: block.sourceBytes } : {}),
      nodes: network.nodes.map(node => ({ ...node, slots: placement.storage[node.id] })),
      adaptive: { ...summarize(placement), recovered: byteVerified },
      baseline: summarize(baseline),
      byteVerified,
      ledger: ledger.slice(),
      audits: audits.slice(),
    }

    const point: HistoryPoint = {
      round: nextRound,
      height: record.height,
      adaptive: Number((latest.adaptive.reachable / CELLS * 100).toFixed(1)),
      static: Number((latest.baseline.reachable / CELLS * 100).toFixed(1)),
      recovered: byteVerified,
    }

    return {
      ...record,
      updatedAt: new Date().toISOString(),
      round: nextRound,
      controls,
      controller: controller.state(),
      blockId: block.blockId,
      sourceBytes: block.sourceBytes,
      fixtureSeed: block.fixtureSeed,
      ledger,
      audits,
      history: [...record.history.slice(-47), point],
      latest,
    }
  }

  private async requireSession(id: string): Promise<SessionRecord> {
    if (!isValidSessionId(id)) {
      throw new ApiError(400, 'Invalid simulation session ID', 'invalid_session_id')
    }
    const record = await this.store.get(id)
    if (!record) {
      throw new ApiError(404, `Simulation session "${id}" not found`, 'session_not_found')
    }
    return record
  }

  async listSessions() {
    const records = await this.store.list()
    return records.map(record => ({
      id: record.id,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      seed: record.seed,
      height: record.height,
      round: record.round,
      blockId: record.blockId,
      sourceBytes: record.sourceBytes ?? null,
      factor: record.latest.adaptive.factor,
      recovered: record.latest.byteVerified,
    }))
  }

  async createSession(input: { id?: unknown; seed?: unknown; controls?: unknown } = {}): Promise<SessionRecord> {
    const id = typeof input.id === 'string' && input.id.trim()
      ? input.id.trim()
      : `sim_${randomUUID().slice(0, 12)}`
    if (!isValidSessionId(id)) {
      throw new ApiError(400, 'Session ID must be 4-64 alphanumeric, dash, or underscore characters', 'invalid_session_id')
    }

    return this.store.withLock(id, async () => {
      const existing = await this.store.get(id)
      if (existing) {
        throw new ApiError(409, `Simulation session "${id}" already exists`, 'session_exists')
      }

      const seed = validateSeed(input.seed, DEMO_BLOCKS[0])
      const controls = validateControls(input.controls, DEFAULT_CONTROLS)
      const block = await this.loadFixtureBlock(1)
      const now = new Date().toISOString()
      const base: SessionRecord = {
        id,
        createdAt: now,
        updatedAt: now,
        seed,
        height: 1,
        round: 0,
        controls,
        controller: new RedundancyController().state(),
        blockId: block.blockId,
        fixtureSeed: block.fixtureSeed,
        ledger: Array<number>(NODE_COUNT).fill(0),
        audits: [],
        history: [],
        latest: {
          seed,
          height: 1,
          round: 0,
          controls,
          blockId: block.blockId,
          nodes: [],
          adaptive: {
            factor: 1.5,
            recovered: false,
            reachable: 0,
            repaired: 0,
            storagePercent: 0,
            finalityMs: null,
            placements: 0,
            dropout: 0,
            timeout: 0,
          },
          baseline: {
            factor: 2,
            recovered: false,
            reachable: 0,
            repaired: 0,
            storagePercent: 0,
            finalityMs: null,
            placements: 0,
            dropout: 0,
            timeout: 0,
          },
          byteVerified: false,
          ledger: Array<number>(NODE_COUNT).fill(0),
          audits: [],
        },
      }
      const next = await this.executeTick(base, block, controls)
      await this.store.save(next)
      return next
    })
  }

  async getSession(id: string): Promise<SessionRecord> {
    return this.requireSession(id)
  }

  async deleteSession(id: string): Promise<void> {
    if (!isValidSessionId(id)) {
      throw new ApiError(400, 'Invalid simulation session ID', 'invalid_session_id')
    }
    const deleted = await this.store.withLock(id, () => this.store.delete(id))
    if (!deleted) {
      throw new ApiError(404, `Simulation session "${id}" not found`, 'session_not_found')
    }
  }

  async tick(id: string, rawControls?: unknown): Promise<SessionRecord> {
    return this.store.withLock(id, async () => {
      const record = await this.requireSession(id)
      const controls = validateControls(rawControls, record.controls)
      const block = await this.resolveSessionBlock(record)
      const next = await this.executeTick(record, block, controls)
      await this.store.save(next)
      return next
    })
  }

  async publish(
    id: string,
    input: { controls?: unknown; text?: unknown; payloadBase64?: unknown },
  ): Promise<SessionRecord> {
    return this.store.withLock(id, async () => {
      const record = await this.requireSession(id)
      const controls = validateControls(input.controls, record.controls)

      let payloadBytes: Uint8Array | undefined
      if (typeof input.payloadBase64 === 'string' && input.payloadBase64.length > 0) {
        const decoded = Buffer.from(input.payloadBase64, 'base64')
        if (!decoded.length) {
          throw new ApiError(400, 'payloadBase64 decoded to empty bytes', 'invalid_payload')
        }
        payloadBytes = new Uint8Array(decoded)
      } else if (typeof input.text === 'string' && input.text.length > 0) {
        payloadBytes = new TextEncoder().encode(input.text)
      }

      const nextHeight = record.height + 1
      const block = payloadBytes
        ? await this.materializeCustomBlock(payloadBytes)
        : await this.loadFixtureBlock(nextHeight)

      const updated: SessionRecord = {
        ...record,
        height: nextHeight,
      }
      const next = await this.executeTick(updated, block, controls)
      await this.store.save(next)
      return next
    })
  }

  async audit(id: string): Promise<SessionRecord> {
    return this.store.withLock(id, async () => {
      let record = await this.requireSession(id)
      const block = await this.resolveSessionBlock(record)
      if (record.audits[0]?.round === record.round) {
        record = await this.executeTick(record, block, record.controls)
      }
      const { network, placement } = this.replayNetwork(
        record.seed,
        record.round,
        record.controls,
        record.latest.adaptive.factor,
      )
      const events = await runAudit(record.round, network.seed, network.nodes, placement.assigned, block.shards)
      const ledger = record.ledger.slice()
      for (const event of events) ledger[event.node] += event.change
      const audits = [...events, ...record.audits].slice(0, 96)
      const next: SessionRecord = {
        ...record,
        updatedAt: new Date().toISOString(),
        ledger,
        audits,
        latest: {
          ...record.latest,
          ledger: ledger.slice(),
          audits: audits.slice(),
        },
      }
      await this.store.save(next)
      return next
    })
  }

  async reset(id: string, input: { seed?: unknown; controls?: unknown } = {}): Promise<SessionRecord> {
    return this.store.withLock(id, async () => {
      const record = await this.requireSession(id)
      const seed = validateSeed(input.seed, DEMO_BLOCKS[0])
      const controls = validateControls(input.controls, DEFAULT_CONTROLS)
      const block = await this.loadFixtureBlock(1)
      const base: SessionRecord = {
        ...record,
        seed,
        height: 1,
        round: 0,
        controls,
        controller: new RedundancyController().state(),
        blockId: block.blockId,
        sourceBytes: undefined,
        fixtureSeed: block.fixtureSeed,
        ledger: Array<number>(NODE_COUNT).fill(0),
        audits: [],
        history: [],
      }
      const next = await this.executeTick(base, block, controls)
      await this.store.save(next)
      return next
    })
  }

  async openings(
    id: string,
    indices: number[],
    fixture = false,
  ): Promise<{ block: MaterializedBlock; packet: SerializedOpeningPacket; rawOpenings: Opening[] }> {
    if (!Array.isArray(indices) || indices.length < 1 || indices.length > 60 ||
      !indices.every(index => Number.isInteger(index) && index >= 0 && index < CELLS)) {
      throw new ApiError(400, 'indices must contain 1 to 60 valid cell coordinates', 'invalid_indices')
    }
    const record = await this.requireSession(id)
    const block = await this.resolveSessionBlock(record)
    const { placement } = this.replayNetwork(
      record.seed,
      record.round,
      record.controls,
      record.latest.adaptive.factor,
    )
    const available = indices.filter(index => fixture || Boolean(placement.mask[index]))
    if (block.lazyCommitted && available.length) {
      ensureRowProofs(block.lazyCommitted, available)
    }
    const rawOpenings = await Promise.all(available.map(index => openShard(index, block.shards, block.book)))
    return {
      block,
      rawOpenings,
      packet: {
        height: record.height,
        blockId: block.blockId,
        commitments: block.book.rows.map(row => hex(row.commitment)),
        openings: rawOpenings.map(opening => ({
          index: opening.index,
          data: hex(opening.data),
          sibling: hex(opening.sibling),
          proof: hex(opening.proof),
        })),
      },
    }
  }

  async sample(
    id: string,
    input: { count?: unknown; rounds?: unknown; tamper?: unknown } = {},
  ): Promise<ServerSampleSession> {
    const count = input.count === undefined ? 16 : Number(input.count)
    const rounds = input.rounds === undefined ? 1 : Number(input.rounds)
    const tamper = Boolean(input.tamper)

    if (!Number.isInteger(count) || count < 1 || count > 30) {
      throw new ApiError(400, 'count must be an integer between 1 and 30', 'invalid_sample_count')
    }
    if (!Number.isInteger(rounds) || rounds < 1 || rounds > 2) {
      throw new ApiError(400, 'rounds must be 1 or 2', 'invalid_sample_rounds')
    }
    if (count * rounds > 60) {
      throw new ApiError(400, 'Total sampled cells cannot exceed 60', 'invalid_sample_count')
    }

    const seed = Math.floor(Math.random() * 0x100000000) >>> 0
    const indices = sampleIndices(seed, count * rounds, CELLS)
    const { block, rawOpenings, packet } = await this.openings(id, indices, false)
    const byIndex = new Map(rawOpenings.map(opening => [opening.index, opening]))

    if (tamper && rawOpenings.length) {
      const original = rawOpenings[0]
      const modified = original.data.slice()
      modified[0] ^= 0x80
      byIndex.set(original.index, { ...original, data: modified })
    }

    const commitments = block.book.rows.map(row => row.commitment)
    const samples: ServerSampleSession['samples'] = []
    const timings: number[] = []

    for (let round = 0; round < rounds; round++) {
      const batch = indices.slice(round * count, (round + 1) * count)
      const available = batch.flatMap(index => {
        const opening = byIndex.get(index)
        return opening ? [opening] : []
      })
      const verification = await verifyOpeningBatch(commitments, available)
      timings.push(Number(verification.ms.toFixed(2)))
      const verified = new Map(available.map((opening, i) => [opening.index, verification.accepted[i]]))
      samples.push(...batch.map(index => ({
        index,
        state: !verified.has(index)
          ? 'missing' as const
          : verified.get(index) ? 'verified' as const : 'invalid' as const,
      })))
    }

    const bytes = sessionBytes(indices.length, rawOpenings.length, true)
    return {
      height: packet.height,
      blockId: packet.blockId,
      seed,
      samples,
      count,
      rounds,
      timings,
      bytes,
      share: bytes / BLOCK_BYTES * 100,
      confidence: samples.every(item => item.state === 'verified') ? detectionConfidence(samples.length) : 0,
      tampered: tamper,
    }
  }
}

export function deserializeOpening(opening: SerializedOpening): Opening {
  try {
    return {
      index: opening.index,
      data: unhex(opening.data),
      sibling: unhex(opening.sibling),
      proof: unhex(opening.proof),
    }
  } catch {
    throw new ApiError(400, 'Invalid hexadecimal opening fields', 'invalid_opening')
  }
}
