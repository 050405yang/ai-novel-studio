import { DatabaseSync } from 'node:sqlite'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { registerChapterGenerationRoutes } from '../server/src/routes/chapters/generate'
import * as generation from '../server/src/services/chapterGeneration/orchestrator'
import { callLlm } from '../server/src/services/llm/caller'
import { ConfigError } from '../server/src/services/llm/errors'

vi.mock('../server/src/services/llm/caller', () => ({ callLlm: vi.fn() }))

async function generationError(prepare: (db: DatabaseSync) => void, verify?: (db: DatabaseSync) => void) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true })
  try {
    applyMigrations(db)
    seedIfEmpty(db)
    db.exec(`
      INSERT INTO novel(id,title,inspiration) VALUES(1,'测试书','灵感');
      INSERT INTO volume(id,novel_id,title,order_index) VALUES(1,1,'第一卷',0);
      INSERT INTO chapter(id,novel_id,volume_id,title,status,content) VALUES(1,1,1,'第一章','written','作者原稿');
    `)
    prepare(db)
    const app = express()
    const router = express.Router()
    registerChapterGenerationRoutes(router, db)
    app.use(express.json(), router)
    const server = app.listen(0, '127.0.0.1')
    await new Promise<void>((resolve, reject) => server.once('listening', resolve).once('error', reject))
    try {
      const { port } = server.address() as AddressInfo
      const response = await fetch(`http://127.0.0.1:${port}/1/chapters/1/generate`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
      })
      const stream = await response.text()
      expect(response.headers.get('content-type')).toContain('text/event-stream')
      expect(stream).not.toMatch(/event: (delta|done|aborted)/)
      expect(stream).not.toContain('内部占位')
      expect(vi.mocked(callLlm)).not.toHaveBeenCalled()
      verify?.(db)
      const events = stream.split('\n\n').filter((event) => event.startsWith('event: error\n'))
      expect(events).toHaveLength(1)
      return JSON.parse(events[0].split('data: ')[1]) as { message: string }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  } finally {
    db.close()
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('正文生成缺少模型配置', () => {
  it.each(['未保存 API Key', '缺少正文生成路由'])('%s 时说明如何设置，保留原稿且不调用模型', async (scenario) => {
    const result = await generationError((db) => {
      if (scenario === '缺少正文生成路由') db.exec("DELETE FROM model_route WHERE task_type = 'prose'")
    }, (db) => {
      expect(db.prepare('SELECT status,content FROM chapter WHERE id=1').get())
        .toMatchObject({ status: 'written', content: '作者原稿' })
      expect(db.prepare('SELECT COUNT(*) AS n FROM chapter_version WHERE chapter_id=1').get()).toMatchObject({ n: 0 })
    })
    expect(result.message).toContain('设置 → 供应商')
    expect(result.message).toContain('API Key')
    expect(result.message).toContain('模型路由')
    expect(result.message).toContain('正文生成')
    expect(result.message).toContain('手写')
    expect(result.message).not.toContain('服务端日志')
  })

  it('配置异常只发固定指引，不向作者透传内部细节', async () => {
    const result = await generationError(() => {
      vi.spyOn(generation, 'generateChapter').mockRejectedValueOnce(new ConfigError('内部占位'))
    })
    expect(result.message).toContain('设置 → 供应商')
  })

  it('普通异常即使含配置关键词，也不误导作者去修改设置', async () => {
    const result = await generationError(() => {
      vi.spyOn(generation, 'generateChapter').mockRejectedValueOnce(new Error('内部占位 API Key'))
    })
    expect(result).toEqual({ message: '生成失败，详情见服务端日志' })
  })
})
