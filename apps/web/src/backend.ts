import type { Controls } from '@ghostchain/core/model'
import type { Session } from './client'
import type { Snapshot } from './protocol'

export interface BackendHistoryPoint {
  round: number
  height: number
  adaptive: number
  static: number
  recovered: boolean
}

export interface BackendSessionRecord {
  id: string
  createdAt: string
  updatedAt: string
  seed: number
  height: number
  round: number
  controls: Controls
  blockId: string
  sourceBytes?: number
  history: BackendHistoryPoint[]
  latest: Snapshot
}

export interface BackendHealth {
  status: string
  service: string
  uptimeSec: number
  kzg: 'ready' | 'unavailable'
  persistence: 'disk' | 'memory'
  sessions: number
  ai: {
    provider: string
    configured: boolean
    allowRemote: boolean
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...init?.headers,
    },
  })
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!contentType.includes('application/json')) {
    throw new Error('Backend API is unavailable on this host.')
  }
  const data = await response.json() as T & { error?: string }
  if (!response.ok) {
    throw new Error(data.error || `Backend returned HTTP ${response.status}`)
  }
  return data
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

export const backendApi = {
  health(): Promise<BackendHealth> {
    return requestJson<BackendHealth>('/api/health')
  },

  async ensureSession(sessionId: string | null, seed: number, controls: Controls): Promise<BackendSessionRecord> {
    if (sessionId) {
      try {
        const res = await requestJson<{ session: BackendSessionRecord }>(`/api/sim/sessions/${encodeURIComponent(sessionId)}`)
        return res.session
      } catch {
        // Fall through to create a fresh session if the stored ID no longer exists.
      }
    }
    const created = await requestJson<{ session: BackendSessionRecord }>('/api/sim/sessions', {
      method: 'POST',
      body: JSON.stringify({ seed, controls }),
    })
    return created.session
  },

  async tick(sessionId: string, controls: Controls): Promise<BackendSessionRecord> {
    const res = await requestJson<{ session: BackendSessionRecord }>(`/api/sim/sessions/${encodeURIComponent(sessionId)}/tick`, {
      method: 'POST',
      body: JSON.stringify({ controls }),
    })
    return res.session
  },

  async publish(sessionId: string, controls: Controls, input?: Uint8Array): Promise<BackendSessionRecord> {
    const body: Record<string, unknown> = { controls }
    if (input) body.payloadBase64 = bytesToBase64(input)
    const res = await requestJson<{ session: BackendSessionRecord }>(`/api/sim/sessions/${encodeURIComponent(sessionId)}/publish`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
    return res.session
  },

  async audit(sessionId: string): Promise<BackendSessionRecord> {
    const res = await requestJson<{ session: BackendSessionRecord }>(`/api/sim/sessions/${encodeURIComponent(sessionId)}/audit`, {
      method: 'POST',
      body: JSON.stringify({}),
    })
    return res.session
  },

  async reset(sessionId: string, seed: number, controls: Controls): Promise<BackendSessionRecord> {
    const res = await requestJson<{ session: BackendSessionRecord }>(`/api/sim/sessions/${encodeURIComponent(sessionId)}/reset`, {
      method: 'POST',
      body: JSON.stringify({ seed, controls }),
    })
    return res.session
  },

  async sample(sessionId: string, count: number, rounds: number, tamper: boolean): Promise<Session> {
    const res = await requestJson<{ sample: Session }>(`/api/sim/sessions/${encodeURIComponent(sessionId)}/sample`, {
      method: 'POST',
      body: JSON.stringify({ count, rounds, tamper }),
    })
    return res.sample
  },
}
