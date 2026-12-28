// 战役五（D174）：平台 profile 数据与约束元信息（参考值状态/默认回退/五阶段/平台要点）
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import {
  PLATFORM_KEYS, PLATFORM_RULE_NOTICE, getPlatformProfile, isValidProfileKey, listPlatformProfiles, platformBriefVars
} from '../server/src/data/platformProfiles'
import { publishPlatformBlockForNovel, savePublishKit } from '../server/src/services/publish/publishKit'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}

describe('平台 profile 数据（参考值）', () => {
  it('4 平台 + generic：每项约束带 status=reference 与 note，五阶段要点非空', () => {
    expect(PLATFORM_KEYS).toEqual(['generic', 'fanqie', 'qidian', 'jinjiang', 'zhihu'])
    for (const key of PLATFORM_KEYS) {
      const p = getPlatformProfile(key)
      expect(p.key).toBe(key)
      expect(p.status).toBe('reference')
      expect(p.note.length).toBeGreaterThan(5)
      expect(p.narrativeForms.length).toBeGreaterThan(0)
      for (const stage of ['positioning', 'planning', 'drafting', 'auditing', 'repairing'] as const) {
        expect(p.guidance[stage].length).toBeGreaterThan(10)
      }
      const rules = [
        p.titleMaxLen, p.titleAllowedPunct, p.blurbMin, p.blurbMax, p.protagonistNameMaxLen,
        p.defaultChapterWords, p.paragraphRules, p.quoteStyle, p.ellipsisStyle,
        p.forbiddenChars, p.forbidEmoji, p.maxTags, p.tagMaxLen
      ]
      for (const r of rules) {
        expect(r.status).toBe('reference')
        expect(r.note.length).toBeGreaterThan(2)
        expect(r.value).not.toBeUndefined()
      }
    }
    expect(getPlatformProfile('fanqie').titleMaxLen.value).toBe(15)
    expect(getPlatformProfile('fanqie').defaultChapterWords.value).toEqual([1800, 2600])
    expect(getPlatformProfile('qidian').defaultChapterWords.value).toEqual([2400, 3600])
  })

  it('isValidProfileKey / 默认 generic / listPlatformProfiles / 规则说明', () => {
    expect(isValidProfileKey('fanqie')).toBe(true)
    expect(isValidProfileKey('generic')).toBe(true)
    expect(isValidProfileKey('unknown')).toBe(false)
    expect(isValidProfileKey(null)).toBe(false)
    expect(getPlatformProfile('nope').key).toBe('generic')
    const list = listPlatformProfiles()
    expect(list).toHaveLength(5)
    expect(list.find((p) => p.key === 'fanqie')?.chapterWords).toEqual([1800, 2600])
    expect(PLATFORM_RULE_NOTICE).toContain('参考规则')
    expect(PLATFORM_RULE_NOTICE).toContain('核对')
  })

  it('platformBriefVars 覆盖 platform_brief 模板变量；未选平台不注入、选定后注入且含参考声明', () => {
    const p = getPlatformProfile('jinjiang')
    const vars = platformBriefVars(p)
    for (const key of ['profileName', 'profileKey', 'forms', 'positioning', 'planning', 'drafting', 'auditing', 'repairing', 'chapterMin', 'chapterMax', 'chapterTarget', 'titleRule', 'blurbRule', 'tagRule', 'paragraphRule', 'quoteRule', 'ellipsisRule', 'ruleNotice']) {
      expect(vars[key], key).toBeTruthy()
    }
    expect(vars.chapterMin).toBe('2600')
    expect(vars.chapterMax).toBe('3800')
    const db = makeDb()
    const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('平台注入测试', 'x')").run().lastInsertRowid)
    // 未选平台（generic）→ 不注入
    expect(publishPlatformBlockForNovel(db, novelId)).toBeNull()
    savePublishKit(db, novelId, { platform: 'fanqie' })
    const block = publishPlatformBlockForNovel(db, novelId)
    expect(block).toContain('【目标平台要求（番茄小说')
    expect(block).toContain('参考值')
    expect(block).toContain('1800–2600')
    expect(block).toContain('平台后台核对')
    db.close()
  })
})
