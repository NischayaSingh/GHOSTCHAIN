import type { IncomingMessage, ServerResponse } from 'node:http'
import { assist } from '../apps/web/assist.ts'

/** Vercel Node.js function for POST /api/assist. */
export default function handler(request: IncomingMessage, response: ServerResponse) {
  return assist(request, response)
}
