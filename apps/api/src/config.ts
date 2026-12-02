import { resolve } from 'node:path'

export type AiProvider = 'gemini' | 'openai' | 'groq'

export interface BackendConfig {
  host: string
  port: number
  dataDir: string
  publicDir: string
  distDir: string
  maxBodyBytes: number
  maxCustomBlockBytes: number
  allowRemoteAi: boolean
  aiProvider?: AiProvider
  rateLimitWindowMs: number
  rateLimitMax: number
  logLevel: 'silent' | 'info' | 'debug'
}

const rootDir = resolve(import.meta.dirname, '../../..')

function parseInteger(value: string | undefined, fallback: number, min: number, max: number): number {
  if (!value) return fallback
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return fallback
  return parsed
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BackendConfig {
  const rawProvider = env.GHOSTCHAIN_AI_PROVIDER
  const aiProvider = rawProvider === 'gemini' || rawProvider === 'openai' || rawProvider === 'groq'
    ? rawProvider
    : undefined

  return {
    host: env.GHOSTCHAIN_HOST || '0.0.0.0',
    port: parseInteger(env.PORT ?? env.GHOSTCHAIN_PORT, 3001, 0, 65535),
    dataDir: resolve(rootDir, env.GHOSTCHAIN_DATA_DIR || '.ghostchain-data'),
    publicDir: resolve(rootDir, env.GHOSTCHAIN_PUBLIC_DIR || 'apps/web/public'),
    distDir: resolve(rootDir, env.GHOSTCHAIN_DIST_DIR || 'dist'),
    maxBodyBytes: parseInteger(env.GHOSTCHAIN_MAX_BODY_BYTES, 8 * 1024 * 1024, 1024, 32 * 1024 * 1024),
    maxCustomBlockBytes: 6 * 1024 * 1024 - 4,
    allowRemoteAi: env.GHOSTCHAIN_ALLOW_REMOTE_AI === 'true',
    aiProvider,
    rateLimitWindowMs: parseInteger(env.GHOSTCHAIN_RATE_LIMIT_WINDOW_MS, 60_000, 1_000, 3_600_000),
    rateLimitMax: parseInteger(env.GHOSTCHAIN_RATE_LIMIT_MAX, 60, 1, 10_000),
    logLevel: env.GHOSTCHAIN_LOG_LEVEL === 'silent' || env.GHOSTCHAIN_LOG_LEVEL === 'debug'
      ? env.GHOSTCHAIN_LOG_LEVEL
      : 'info',
  }
}
