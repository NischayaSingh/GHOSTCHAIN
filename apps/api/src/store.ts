import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AuditEvent } from '@ghostchain/core/audit'
import type { Controls } from '@ghostchain/core/model'
import type { ControllerState } from '@ghostchain/core/redundancy'
import type { Node, RoundMetrics } from '@ghostchain/core/sim'

export interface Snapshot {
  seed: number
  height: number
  round: number
  controls: Controls
  blockId: string
  sourceBytes?: number
  nodes: Node[]
  adaptive: RoundMetrics
  baseline: RoundMetrics
  byteVerified: boolean
  ledger: number[]
  audits: AuditEvent[]
}

export interface HistoryPoint {
  round: number
  height: number
  adaptive: number
  static: number
  recovered: boolean
}

export interface SessionRecord {
  id: string
  createdAt: string
  updatedAt: string
  seed: number
  height: number
  round: number
  controls: Controls
  controller: ControllerState
  blockId: string
  sourceBytes?: number
  fixtureSeed?: number
  ledger: number[]
  audits: AuditEvent[]
  history: HistoryPoint[]
  latest: Snapshot
}

const sessionIdPattern = /^[a-zA-Z0-9_-]{4,64}$/
const blockKeyPattern = /^0x[0-9a-f]{64}$/i

export function isValidSessionId(id: string): boolean {
  return sessionIdPattern.test(id)
}

export function isValidBlockKey(key: string): boolean {
  return blockKeyPattern.test(key)
}

export class SessionStore {
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly payloads = new Map<string, Uint8Array>()
  private readonly locks = new Map<string, Promise<void>>()
  private readonly dataDir: string
  private persistent = true
  private initialized = false

  constructor(dataDir: string) {
    this.dataDir = dataDir
  }

  get isPersistent(): boolean {
    return this.persistent
  }

  private sessionsDir(): string {
    return join(this.dataDir, 'sessions')
  }

  private blocksDir(): string {
    return join(this.dataDir, 'blocks')
  }

  async init(): Promise<void> {
    if (this.initialized) return
    this.initialized = true
    try {
      await mkdir(this.sessionsDir(), { recursive: true })
      await mkdir(this.blocksDir(), { recursive: true })
      const files = await readdir(this.sessionsDir())
      for (const file of files) {
        if (!file.endsWith('.json')) continue
        const id = file.slice(0, -5)
        if (!isValidSessionId(id)) continue
        try {
          const raw = await readFile(join(this.sessionsDir(), file), 'utf8')
          const parsed = JSON.parse(raw) as SessionRecord
          if (parsed && typeof parsed.id === 'string' && parsed.id === id) {
            this.sessions.set(id, parsed)
          }
        } catch {
          // Ignore corrupt session files on startup.
        }
      }
    } catch {
      this.persistent = false
    }
  }

  async withLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(sessionId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>(resolve => { release = resolve })
    const chained = previous.then(() => current)
    this.locks.set(sessionId, chained)
    await previous
    try {
      return await fn()
    } finally {
      release()
      if (this.locks.get(sessionId) === chained) {
        this.locks.delete(sessionId)
      }
    }
  }

  async list(): Promise<SessionRecord[]> {
    await this.init()
    return [...this.sessions.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async get(id: string): Promise<SessionRecord | undefined> {
    await this.init()
    if (!isValidSessionId(id)) return undefined
    return this.sessions.get(id)
  }

  async save(record: SessionRecord): Promise<void> {
    await this.init()
    if (!isValidSessionId(record.id)) throw new Error('Invalid session ID')
    this.sessions.set(record.id, record)
    if (!this.persistent) return
    const target = join(this.sessionsDir(), `${record.id}.json`)
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`
    try {
      await writeFile(temp, JSON.stringify(record, null, 2) + '\n', 'utf8')
      await rename(temp, target)
    } catch {
      this.persistent = false
      await rm(temp, { force: true }).catch(() => undefined)
    }
  }

  async delete(id: string): Promise<boolean> {
    await this.init()
    if (!isValidSessionId(id)) return false
    const existed = this.sessions.delete(id)
    if (this.persistent && existed) {
      await rm(join(this.sessionsDir(), `${id}.json`), { force: true }).catch(() => undefined)
    }
    return existed
  }

  async saveCustomPayload(blockId: string, payload: Uint8Array): Promise<void> {
    await this.init()
    if (!isValidBlockKey(blockId)) throw new Error('Invalid block ID')
    this.payloads.set(blockId, payload)
    if (!this.persistent) return
    try {
      await writeFile(join(this.blocksDir(), `${blockId}.payload`), payload)
    } catch {
      this.persistent = false
    }
  }

  async loadCustomPayload(blockId: string): Promise<Uint8Array | undefined> {
    await this.init()
    if (!isValidBlockKey(blockId)) return undefined
    const cachedPayload = this.payloads.get(blockId)
    if (cachedPayload) return cachedPayload
    if (!this.persistent) return undefined
    try {
      const payload = new Uint8Array(await readFile(join(this.blocksDir(), `${blockId}.payload`)))
      this.payloads.set(blockId, payload)
      return payload
    } catch {
      return undefined
    }
  }
}
