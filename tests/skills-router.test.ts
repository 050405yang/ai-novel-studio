// 技能路由（skills/router.ts）：按任务单/角色条件加载写正文方法论（渐进披露）
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { resolveSkills, renderSkillsBlock, skillsForRole } from '../server/src/skills/router'
import { buildChapterReviewContext, buildFixContext, buildPatchContext } from '../server/src/services/context/dynamic'
import { BUILTIN_SKILLS } from '../server/src/skills/library'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}

describe('技能路由（skills/router）', () => {
  it('种子：内置技能入库（按 name 幂等），内置 agent 按角色挂载', () => {
    const db = makeDb()
    const rows = db.prepare('SELECT name, tags FROM skill').all() as Array<{ name: string; tags: string }>
    expect(rows.length).toBe(BUILTIN_SKILLS.length)
    expect(rows.map((r) => r.name)).toContain('章尾钩子十三式')
    expect(rows.every((r) => r.tags.length > 0)).toBe(true)

    const before = db.prepare('SELECT COUNT(*) AS c FROM skill').get() as { c: number }
    seedIfEmpty(db)
    const after = db.prepare('SELECT COUNT(*) AS c FROM skill').get() as { c: number }
    expect(after.c).toBe(before.c)

    // 内置角色默认挂载（按 ROLE_DEFAULT_SKILLS）
    expect(skillsForRole(db, 'editor')).toContain('章尾钩子十三式')
    expect(skillsForRole(db, 'reviewer')).toContain('写前一致性自查')
    expect(skillsForRole(db, 'style_advisor')).toContain('描写与去 AI 味')
    // agent_skill 挂载表也有记录（UI 回显用）
    const linked = db
      .prepare("SELECT s.name FROM agent_skill a JOIN skill s ON s.id = a.skill_id JOIN agent g ON g.id = a.agent_id WHERE g.role = 'editor'")
      .all() as Array<{ name: string }>
    expect(linked.map((l) => l.name)).toContain('章尾钩子十三式')
    db.close()
  })

  it('条件触发：任务单含对话/冲突关键词命中对话与潜台词；无关键词时只回常驻技能', () => {
    const db = makeDb()
    const dialogue = resolveSkills(db, { taskText: '主角与师父对话，道出当年真相' })
    expect(dialogue.map((s) => s.name)).toContain('对话与潜台词')
    expect(dialogue.length).toBeLessThanOrEqual(3)

    const fight = resolveSkills(db, { taskText: '双方对峙，打斗一触即发' })
    expect(fight.map((s) => s.name)).toContain('冲突与张力')

    const plain = resolveSkills(db, { taskText: '雨夜，他站在屋檐下' })
    expect(plain.map((s) => s.name)).not.toContain('对话与潜台词')
    // 常驻技能（tags 含 常驻）仍应加载
    expect(plain.map((s) => s.name)).toContain('章尾钩子十三式')
    db.close()
  })

  it('角色挂载：角色技能并入结果（matchedBy=role）；only 白名单过滤', () => {
    const db = makeDb()
    const byRole = resolveSkills(db, { role: 'editor', taskText: '' })
    expect(byRole.some((s) => s.matchedBy === 'role')).toBe(true)
    expect(byRole.length).toBeLessThanOrEqual(3)

    const only = resolveSkills(db, { taskText: '对话', only: ['对话与潜台词'] })
    expect(only.map((s) => s.name)).toEqual(['对话与潜台词'])
    db.close()
  })

  it('renderSkillsBlock：命中时带【本章写作技法（按需加载）】与###技能名；无技能表/无命中返回空串', () => {
    const db = makeDb()
    const block = renderSkillsBlock(db, { taskText: '主角与师父对话' })
    expect(block).toContain('【本章写作技法（按需加载）】')
    expect(block).toContain('### 对话与潜台词')
    expect(block.length).toBeGreaterThan(200)

    // 空库：无技能表 → 返回空串（不抛错）
    const empty = new DatabaseSync(':memory:')
    expect(renderSkillsBlock(empty, { taskText: '对话' })).toBe('')
    empty.close()
    db.close()
  })

  it('内置技能正文：每个技能都有 description + 自检（可执行清单），且不超过预算量级', () => {
    for (const s of BUILTIN_SKILLS) {
      expect(s.name.length).toBeGreaterThan(0)
      expect(s.description.length).toBeGreaterThan(10)
      expect(s.body.length).toBeGreaterThan(300)
      expect(s.body).toContain('自检')
    }
    expect(BUILTIN_SKILLS.length).toBeGreaterThanOrEqual(8)
  })

  it('per-novel override: same-name book skill overrides builtin for that book only', () => {
    const db = makeDb()
    const bookId = 100
    const ins = db.prepare('INSERT INTO skill (name, description, body_md, novel_id, tags) VALUES (?, ?, ?, ?, ?)')
    ins.run('章尾钩子十三式', 'book custom hook', 'BOOK_CUSTOM_BODY', bookId, 'hook')

    // book 100 用书自定义正文 + 描述（only 限定只看这条技能）
    const blk100 = renderSkillsBlock(db, { taskText: '', novelId: bookId, only: ['章尾钩子十三式'] })
    expect(blk100).toContain('BOOK_CUSTOM_BODY')
    expect(blk100).not.toContain('每章结尾必须留一个')

    // 其他书（200）仍用内置正文
    const blk200 = renderSkillsBlock(db, { taskText: '', novelId: 200, only: ['章尾钩子十三式'] })
    expect(blk200).toContain('每章结尾必须留一个')
    expect(blk200).not.toContain('BOOK_CUSTOM_BODY')

    // 书独有技能：仅该书路由可见
    ins.run('本书专属技法', 'book only', 'BOOK_ONLY_BODY', bookId, '常驻')
    const names100 = resolveSkills(db, { taskText: '雨夜', novelId: bookId, limit: 8 }).map((s) => s.name)
    const names200 = resolveSkills(db, { taskText: '雨夜', novelId: 200, limit: 8 }).map((s) => s.name)
    expect(names100).toContain('本书专属技法')
    expect(names200).not.toContain('本书专属技法')
    db.close()
  })

  it('新增技能触发：黄金三章/爽点/悬疑/长程结构按任务单关键词命中', () => {
    const db = makeDb()
    const hit = (taskText: string): string[] => resolveSkills(db, { taskText, limit: 4 }).map((s) => s.name)
    expect(hit('新书黄金三章开篇设计')).toContain('黄金三章与开篇留存')
    expect(hit('本章打脸爽点兑现')).toContain('爽点节奏与期待感')
    expect(hit('命案悬疑线索反转')).toContain('悬疑与对比')
    expect(hit('卷纲三线规划换地图')).toContain('长程结构与卷纲')
    db.close()
  })

  it('审校与拆书技能：任务单关键词触发 + reviewer 角色常驻 + 审核上下文注入', () => {
    const db = makeDb()
    expect(resolveSkills(db, { taskText: '本章审校改稿问题清单', limit: 4 }).map((s) => s.name)).toContain('网文章节审校清单')
    expect(resolveSkills(db, { taskText: '拆书参考对标仿写', limit: 4 }).map((s) => s.name)).toContain('拆书与仿写方法')
    expect(skillsForRole(db, 'reviewer')).toContain('网文章节审校清单')

    const novelId = Number(
      db.prepare('INSERT INTO novel (inspiration, title, framing_json) VALUES (?, ?, ?)').run('灵感', '审核书', '{}').lastInsertRowid
    )
    const volumeId = Number(
      db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid
    )
    const chapterId = Number(
      db.prepare("INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status) VALUES (?, ?, '第1章', '审校本章：问题清单', '{}', '正文', 'written')").run(novelId, volumeId).lastInsertRowid
    )
    const ctx = buildChapterReviewContext(db, novelId, chapterId, '正文')
    const prompt = ctx[0]?.content ?? ''
    expect(prompt).toContain('【本章写作技法（按需加载）】')
    expect(prompt).toContain('### 网文章节审校清单')
    expect(prompt).toContain('【章节正文】')
    db.close()
  })

  it('改稿最小修改法：任务单关键词触发 + 修复/补丁上下文按需注入', () => {
    const db = makeDb()
    expect(resolveSkills(db, { taskText: '本章改稿修订润色', limit: 4 }).map((s) => s.name)).toContain('改稿最小修改法')
    const novelId = Number(
      db.prepare('INSERT INTO novel (inspiration, title, framing_json) VALUES (?, ?, ?)').run('灵感', '改稿书', '{}').lastInsertRowid
    )
    const ctx = buildFixContext(db, novelId, 1, '原正文', [{ severity: 'medium', problem: 'x' }])
    const fixPrompt = ctx[0]?.content ?? ''
    expect(fixPrompt).toContain('【本章写作技法（按需加载）】')
    expect(fixPrompt).toContain('### 改稿最小修改法')
    expect(fixPrompt).toContain('请输出 JSON')
    const patchCtx = buildPatchContext(db, novelId, 1, '原正文', [{ severity: 'medium', problem: 'x' }])
    expect(patchCtx[0]?.content ?? '').toContain('### 改稿最小修改法')
    db.close()
  })
})
