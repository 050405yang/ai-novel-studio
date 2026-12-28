// 战役八（D177）：记忆分层（book / genre / workflow）+ 按任务 kind 路由 + 默认回落
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { upsertMemory, listMemory, memoryBlockForNovel, resolveMemoryLayers } from '../server/src/services/story/memory'

function makeDb(): { db: DatabaseSync; novelId: number } {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('记忆书')").run().lastInsertRowid)
  return { db, novelId }
}

describe('记忆层 genre/workflow', () => {
  it('按任务 kind 选层顺序可解释、未知 kind 回落默认顺序', () => {
    expect(resolveMemoryLayers('chapter_draft').layers).toEqual(['workflow', 'genre', 'book'])
    expect(resolveMemoryLayers('volume_plan').layers).toEqual(['genre', 'workflow', 'book'])
    expect(resolveMemoryLayers('review').layers).toEqual(['workflow', 'book', 'genre'])
    const fallback = resolveMemoryLayers('unknown-kind')
    expect(fallback.layers).toEqual(['book', 'workflow', 'genre'])
    expect(fallback.reason).toContain('默认')
  })
  it('upsert 写入分层 + list 按层过滤；非法层 400', () => {
    const { db, novelId } = makeDb()
    upsertMemory(db, novelId, { owner: 'book', kind: 'plot', text: '题材：悬疑要早埋线索', layer: 'genre' })
    upsertMemory(db, novelId, { owner: 'book', kind: 'decision', text: '流程：先写纲再动笔', layer: 'workflow' })
    upsertMemory(db, novelId, { owner: 'book', kind: 'fact', text: '本书事实：主角怕水', layer: 'book' })
    expect(listMemory(db, novelId, { owner: 'book', layer: 'genre' }).map((e) => e.text)).toEqual(['题材：悬疑要早埋线索'])
    expect(listMemory(db, novelId, { owner: 'book', layer: 'workflow' })[0].layer).toBe('workflow')
    expect(listMemory(db, novelId, { owner: 'book', layer: 'book' }).length).toBe(1)
    expect(() => upsertMemory(db, novelId, { owner: 'book', kind: 'plot', text: 'x层', layer: 'bad' })).toThrow()
    db.close()
  })
  it('注入块按 taskKind 顺序排列各层，未命中层不出现；作者偏好始终在前', () => {
    const { db, novelId } = makeDb()
    upsertMemory(db, novelId, { owner: 'author', kind: 'style', text: '少用形容词' })
    upsertMemory(db, novelId, { owner: 'book', kind: 'plot', text: '题材：悬疑要早埋线索', layer: 'genre' })
    upsertMemory(db, novelId, { owner: 'book', kind: 'decision', text: '流程：先写纲再动笔', layer: 'workflow' })
    const draft = memoryBlockForNovel(db, novelId, { taskKind: 'chapter_draft' })
    expect(draft).toContain('取层顺序：workflow → genre → book')
    expect(draft.indexOf('写作流程记忆')).toBeLessThan(draft.indexOf('题材记忆'))
    const plan = memoryBlockForNovel(db, novelId, { taskKind: 'volume_plan' })
    expect(plan.indexOf('题材记忆')).toBeLessThan(plan.indexOf('写作流程记忆'))
    expect(plan.indexOf('作者偏好')).toBeLessThan(plan.indexOf('题材记忆'))
    db.close()
  })
})
