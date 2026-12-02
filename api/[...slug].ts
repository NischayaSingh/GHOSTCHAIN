import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createApiContext, createApiRouter } from '../apps/api/src/router.ts'

const dataDir = process.env.GHOSTCHAIN_DATA_DIR || (process.env.VERCEL ? join(tmpdir(), 'ghostchain-data') : undefined)
const handleApi = createApiRouter(createApiContext(dataDir ? { dataDir } : {}))

export default async function handler(request: IncomingMessage, response: ServerResponse) {
  const handled = await handleApi(request, response)
  if (!handled && !response.writableEnded) {
    response.statusCode = 404
    response.setHeader('Content-Type', 'application/json; charset=utf-8')
    response.end(JSON.stringify({ error: 'Not found', code: 'not_found' }))
  }
}
