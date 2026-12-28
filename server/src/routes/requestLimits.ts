import { rateLimit } from 'express-rate-limit'

const defaults = {
  windowMs: 60_000,
  limit: 10,
  standardHeaders: true as const,
  legacyHeaders: false as const
}

/** LLM-backed POST endpoints: reject before work starts, including before SSE headers. */
export function createLlmPostLimit(limit = defaults.limit) {
  return rateLimit({ ...defaults, limit })
}
