export type LogLevel = 'silent' | 'info' | 'debug'

export interface Logger {
  info(event: string, fields?: Record<string, unknown>): void
  debug(event: string, fields?: Record<string, unknown>): void
  error(event: string, fields?: Record<string, unknown>): void
}

const secretKeys = /key|token|secret|authorization|password/i

function sanitize(fields?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!fields) return undefined
  const clean: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) {
    clean[key] = secretKeys.test(key) ? '[REDACTED]' : value
  }
  return clean
}

export function createLogger(level: LogLevel = 'info'): Logger {
  function emit(kind: 'info' | 'debug' | 'error', event: string, fields?: Record<string, unknown>) {
    if (level === 'silent') return
    if (kind === 'debug' && level !== 'debug') return
    const payload = JSON.stringify({
      ts: new Date().toISOString(),
      level: kind,
      event,
      ...sanitize(fields),
    })
    if (kind === 'error') console.error(payload)
    else console.log(payload)
  }

  return {
    info: (event, fields) => emit('info', event, fields),
    debug: (event, fields) => emit('debug', event, fields),
    error: (event, fields) => emit('error', event, fields),
  }
}
