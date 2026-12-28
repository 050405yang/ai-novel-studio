// 文字硬伤 / 注水与信息密度 / 细节层维度 / 章尾钩子链（写前提示 + 统一问题清单）
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { checkTextWounds, checkInfoDensity } from '../server/src/services/consistency/quality/wounds'
import { scanNoAi, checkQuality } from '../server/src/services/consistency/quality/engine'
import { previousHookHint, HOOK_HINT_HEADER } from '../server/src/services/story/hookChain'
import { buildChapterWriteContext } from '../server/src/services/context/dynamic'
import { listConsistencyIssues } from '../server/src/services/consistency/issues'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

function seedBook(db: DatabaseSync, contents: string[]): { novelId: number; ids: number[] } {
  const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '钩子与硬伤测试书').lastInsertRowid)
  const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
  const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
  const ids: number[] = []
  contents.forEach((c, i) => ids.push(Number(ins.run(novelId, volId, `第${i + 1}章`, c).lastInsertRowid)))
  return { novelId, ids }
}

describe('文字硬伤 checkTextWounds', () => {
  it('半角标点 / 引号不成对 / 省略号 / 破折号 / 汉字间空格 / 重复字 / 连续叹问', () => {
    expect(checkTextWounds('他说,好.').some((i) => i.code === 'WOUND_HALFWIDTH' && i.level === 'P1')).toBe(true)
    expect(checkTextWounds('圆周率是 3.14，网址 http://a.b').some((i) => i.code === 'WOUND_HALFWIDTH')).toBe(false)
    expect(checkTextWounds('「你来了。').some((i) => i.code === 'WOUND_QUOTE')).toBe(true)
    expect(checkTextWounds('他想了想...然后走了。').some((i) => i.code === 'WOUND_ELLIPSIS')).toBe(true)
    expect(checkTextWounds('他停了一下—转身就走。').some((i) => i.code === 'WOUND_DASH')).toBe(true)
    expect(checkTextWounds('他 走了').some((i) => i.code === 'WOUND_SPACE')).toBe(true)
    expect(checkTextWounds('他的的书').some((i) => i.code === 'WOUND_DUPE')).toBe(true)
    expect(checkTextWounds('太好了！！').some((i) => i.code === 'WOUND_PUNCT')).toBe(true)
  })

  it('干净正文无硬伤；checkQuality 合并硬伤条目', () => {
    const clean = '雨下了一夜。\n\n林昭把窗推开一条缝，冷风钻进来。\n\n「走吧。」他说。'
    expect(checkTextWounds(clean)).toEqual([])
    const r = checkQuality('他说,好。')
    expect(r.issues.some((i) => i.code === 'WOUND_HALFWIDTH')).toBe(true)
  })
})

describe('注水与信息密度 checkInfoDensity', () => {
  it('注水/套式词过密才报；正常叙述不报', () => {
    const dense = '顿时，顿时，顿时，顿时，顿时，顿时。'
    expect(checkInfoDensity(dense).some((i) => i.code === 'FILLER_DENSE')).toBe(true)
    expect(checkInfoDensity('雨停之后，他收起伞，推门走了出去。').some((i) => i.code === 'FILLER_DENSE')).toBe(false)
  })

  it('低信息段：≥5 段时后段反复堆同一段话被识别', () => {
    const p0 = '清晨的渡口起了一层薄雾，船夫把缆绳解开，木桨在水面划出沉闷的声响，岸边的芦苇一齐倒向东方。'
    const rep = '他站在那里看着水面什么也没有说什么也没有做只是看着。'
    const text = [p0, rep, rep, rep, rep, rep].join('\n\n')
    const r = checkInfoDensity(text)
    expect(r.some((i) => i.code === 'LOW_INFO_PARAS')).toBe(true)
  })
})

describe('细节层维度（scanNoAi）', () => {
  it('精确数字：体感时间/数字过度精确命中 exactNumber', () => {
    const r = scanNoAi('他等了47分钟，又走了3公里，最后看了3.5小时的书。')
    const dim = r.dims.find((d) => d.key === 'exactNumber')
    expect(dim?.count).toBe(3)
    expect(dim?.points ?? 0).toBeGreaterThan(0)
  })

  it('句首主语齐全：≥8 句且 ≥70% 以人称主语开头命中 subjectFull', () => {
    const r = scanNoAi('他走了。她坐下。我抬头。你说话。他们离开。我们回去。它响了。他笑了。')
    expect(r.dims.find((d) => d.key === 'subjectFull')?.points ?? 0).toBeGreaterThan(0)
  })
})

describe('章尾钩子链', () => {
  it('previousHookHint：上一章钩子归类 → 本章换型提示；首章/无正文返回空串', () => {
    const db = makeDb()
    const { novelId, ids } = seedBook(db, ['他握紧刀：「谁？」', ''])
    const hint = previousHookHint(db, novelId, ids[1])
    expect(hint.startsWith(HOOK_HINT_HEADER)).toBe(true)
    expect(hint).toContain('悬念提问')
    expect(hint).toContain('换型')
    expect(previousHookHint(db, novelId, ids[0])).toBe('')
    expect(previousHookHint(db, 99999, ids[1])).toBe('')
    db.close()
  })

  it('buildChapterWriteContext：默认注入【上一章章尾钩子】；include 不含 hook 时不注入', () => {
    const db = makeDb()
    const { novelId, ids } = seedBook(db, ['他握紧刀：「谁？」', ''])
    const full = buildChapterWriteContext(db, novelId, ids[1]).messages[0].content ?? ''
    expect(full).toContain(HOOK_HINT_HEADER)
    expect(full).toContain('悬念提问')
    const filtered = buildChapterWriteContext(db, novelId, ids[1], { include: ['contract', 'summary'] }).messages[0].content ?? ''
    expect(filtered).not.toContain(HOOK_HINT_HEADER)
    db.close()
  })

  it('统一问题清单：连续同型钩子 HOOK_SAME（技能→章尾钩子十三式）＋ 文字硬伤 WOUND_*', () => {
    const db = makeDb()
    const { novelId } = seedBook(db, [
      '他翻开信封，最后一封信竟是他自己写的。',
      '门开了，站在那里的原来是他。',
      '他停了一下—转身就走，嘴上说着,没事。'
    ])
    const r = listConsistencyIssues(db, novelId)
    const same = r.issues.find((i) => i.code === 'HOOK_SAME')
    expect(same).toBeTruthy()
    expect(same?.chapter).toBe(2)
    expect(same?.skill).toBe('章尾钩子十三式')
    const wound = r.issues.find((i) => i.code === 'WOUND_HALFWIDTH')
    expect(wound).toBeTruthy()
    expect(wound?.source).toBe('style')
    expect(wound?.chapter).toBe(3)
    db.close()
  })
})
