// 战役五（D174）：平台格式润色闭环（profile 驱动确定性格式化 + 保真校验 + 可选写库/写版本）
import type { DatabaseSync } from 'node:sqlite'
import { applyPolishBatches } from '../polish/rules'
import { checkFidelity, type FidelityReport } from '../polish/fidelity'
import { diffLines } from '../diff'
import { persistSnapshotVersion } from '../chapterGeneration/persistence'
import { advanceStageSafely } from '../settle/stage'
import { getPlatformProfile, PLATFORM_RULE_NOTICE, isValidProfileKey, type PlatformKey } from '../../data/platformProfiles'
import { formatCheck, type CheckLevel } from './formatCheck'
import { getPublishChapters, publishFieldsForCheck, publishPlatformKey } from './publishKit'

export interface PlatformPolishChange { chapterId: number; chapterTitle: string; rule: string; from: string; to: string }
export interface PlatformPolishRemaining { field: string; code: string; level: CheckLevel; message: string; chapterId?: number }
export interface PlatformPolishChapter {
  chapterId: number; title: string; changed: boolean; applied: boolean
  before: string; after: string; changes: Array<{ rule: string; from: string; to: string }>
  fidelity: FidelityReport
  diff: { lines: Array<{ type: string; text: string }>; added: number; removed: number }
  versionId?: number
}

export interface PublishPolishResult {
  ok: true
  platform: PlatformKey
  platformName: string
  ruleNotice: string
  applied: boolean
  content: string
  perChapter: PlatformPolishChapter[]
  changes: PlatformPolishChange[]
  remaining: PlatformPolishRemaining[]
  fidelity: FidelityReport
}

export function protectedNamesForNovel(db: DatabaseSync, novelId: number): Array<{ name: string; aliases: string[] }> {
  const parse = (raw: unknown): string[] => {
    try { const v = JSON.parse(String(raw ?? '[]')); return Array.isArray(v) ? v.map(String) : [] } catch { return [] }
  }
  const chars = db.prepare('SELECT name, aliases_json FROM character WHERE novel_id = ?').all(novelId) as Array<{ name: string; aliases_json: string }>
  const entries = db.prepare('SELECT name, aliases_json FROM world_entry WHERE novel_id = ?').all(novelId) as Array<{ name: string; aliases_json: string }>
  return [...chars, ...entries].map((r) => ({ name: r.name, aliases: parse(r.aliases_json) }))
}

export function polishNovelPlatform(
  db: DatabaseSync, novelId: number,
  opts: { platform?: string; chapterIds?: number[]; apply?: boolean } = {}
): PublishPolishResult {
  if (opts.platform !== undefined && !isValidProfileKey(opts.platform)) {
    throw Object.assign(new Error('未知平台：可选 generic/fanqie/qidian/jinjiang/zhihu'), { status: 400 })
  }
  if (!db.prepare('SELECT id FROM novel WHERE id = ?').get(novelId)) throw Object.assign(new Error('novel not found'), { status: 404 })
  const platformKey = (opts.platform ?? publishPlatformKey(db, novelId)) as PlatformKey
  const profile = getPlatformProfile(platformKey)
  const protectedNames = protectedNamesForNovel(db, novelId)
  const chapters = getPublishChapters(db, novelId, opts.chapterIds)
  const apply = opts.apply !== false
  const perChapter: PlatformPolishChapter[] = []
  const allChanges: PlatformPolishChange[] = []
  const simulated: Array<{ id: number; title: string; content: string }> = []
  const remaining: PlatformPolishRemaining[] = []
  let aggOk = true
  let aggChecked = 0
  const aggMissingNames: string[] = []
  const aggMissingQuotes: string[] = []
  const aggMissingNumbers: Array<{ before: string; after: string }> = []

  for (const ch of chapters) {
    const chapterId = Number(ch.id)
    const title = String(ch.title ?? '')
    const before = String(ch.content ?? '')
    const r = applyPolishBatches(before, ['platform'], profile)
    const changed = r.text !== before
    let after = r.text
    let applied = false
    let versionId: number | undefined
    const fidelity = checkFidelity(before, after, protectedNames)
    if (changed && fidelity.ok) {
      if (apply) {
        db.exec('BEGIN')
        try {
          versionId = persistSnapshotVersion(db, chapterId, before, '平台格式润色前快照')
          const wordCount = (after.match(/[\u4e00-\u9fff]/g) ?? []).length
          db.prepare("UPDATE chapter SET content = ?, word_count = ?, updated_at = datetime('now') WHERE id = ? AND novel_id = ?").run(after, wordCount, chapterId, novelId)
          db.exec('COMMIT')
          applied = true
          try { advanceStageSafely(db, chapterId, 'polished', { by: 'publish-polish' }) } catch { /* 阶段不阻断 */ }
        } catch (e) {
          db.exec('ROLLBACK')
          throw e
        }
      }
    } else if (changed && !fidelity.ok) {
      // 保真失败：只报不改，保留原正文，让作者回退检查
      after = before
      remaining.push({ field: 'chapter', code: 'FIDELITY_FAILED', level: 'warn', chapterId, message: `第 ${title || chapterId} 章保真核对未通过（专名/引号/数字变化），已跳过自动修复` })
    }
    aggChecked += fidelity.checkedNames
    aggOk = aggOk && fidelity.ok
    aggMissingNames.push(...fidelity.missingNames)
    aggMissingQuotes.push(...fidelity.missingQuotes)
    aggMissingNumbers.push(...fidelity.changedNumbers)
    const diff = diffLines(before, after)
    perChapter.push({
      chapterId, title, changed, applied, before, after,
      changes: r.changes.map((c) => ({ rule: c.rule, from: c.from, to: c.to })),
      fidelity, diff, versionId
    })
    for (const c of r.changes) allChanges.push({ chapterId, chapterTitle: title, rule: c.rule, from: c.from, to: c.to })
    simulated.push({ id: chapterId, title, content: after })
  }

  const fields = publishFieldsForCheck(db, novelId)
  fields.platform = platformKey
  const check = formatCheck({
    profile, fields,
    chapters: simulated.map((c) => ({ id: c.id, title: c.title, content: c.content }))
  })
  for (const r of check.results) {
    if (r.level === 'pass') continue
    if (remaining.some((x) => x.code === r.code && x.chapterId === r.chapterId && x.field === r.field)) continue
    remaining.push({ field: r.field, code: r.code, level: r.level, message: r.message, chapterId: r.chapterId })
  }
  const content = perChapter.length === 1 ? perChapter[0].after : perChapter.map((c) => c.after).join('\n\n')
  return {
    ok: true, platform: platformKey, platformName: profile.name, ruleNotice: PLATFORM_RULE_NOTICE,
    applied: perChapter.some((c) => c.applied), content, perChapter, changes: allChanges, remaining,
    fidelity: {
      ok: aggOk,
      checkedNames: aggChecked,
      missingNames: [...new Set(aggMissingNames)],
      missingQuotes: [...new Set(aggMissingQuotes)],
      changedNumbers: aggMissingNumbers
    }
  }
}
