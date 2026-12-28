// D160：首启引导跳过标记持久化（bootstrap 返回 onboardingSkipped，重载不弹回引导）
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import type { Server } from 'node:http'
import express from 'express'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { createSettingsRouter } from '../server/src/routes/settings'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { originGuard } from '../server/src/services/security'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}

async function withServer(app: express.Express, fn: (base: string) => Promise<void>): Promise<void> {
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s))
  })
  const { port } = server.address() as { port: number }
  try {
    await fn(`http://127.0.0.1:${port}`)
  } finally {
    server.close()
  }
}

describe('D160 首启引导跳过 API', () => {
  it('bootstrap 初始 onboardingSkipped=false；POST skip 后为 true 且保持', async () => {
    const db = makeDb()
    const app = express()
    app.use(originGuard)
    app.use(express.json())
    app.use('/api/settings', createSettingsRouter(db))
    app.use(apiErrorMiddleware)
    await withServer(app, async (base) => {
      const before = (await (await fetch(`${base}/api/settings/bootstrap`)).json()) as {
        onboardingSkipped: boolean
        hasApiKey: boolean
      }
      expect(before.onboardingSkipped).toBe(false)
      expect(before.hasApiKey).toBe(false)
      const skip = await fetch(`${base}/api/settings/onboarding/skip`, { method: 'POST' })
      expect(skip.status).toBe(200)
      const after = (await (await fetch(`${base}/api/settings/bootstrap`)).json()) as { onboardingSkipped: boolean }
      expect(after.onboardingSkipped).toBe(true)
    })
    db.close()
  })
})
