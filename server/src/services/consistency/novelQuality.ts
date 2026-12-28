/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/novelQuality.ts —— 从 Studio 数据库读章节，跑 AI 味分项评分 + 章节体检（只读、零模型）。
 */
import type { DatabaseSync } from 'node:sqlite'
import { loadOrderedNovelChapters } from './novelChapters'
import { analyzeQuality, summarizeQuality, type QualityResult, type NoAiResult } from './quality/engine'

export interface NovelQualityChapter {
  chapter: number
  title: string
  quality: QualityResult
  noai: NoAiResult
}

export interface NovelQualityReport {
  ok: boolean
  novelId: number
  checkedChapters: number
  chapters: NovelQualityChapter[]
  avgNoAiScore: number
  byLevel: Record<string, number>
  report: string
}

// 长篇纪律：800 章全量体检 ~1.7s；按「连接 + 章 id + 内容哈希」缓存单章结果，
// 只改一章后重跑全书体检只重算该章（重复打开面板毫秒级）。缓存上限 2000 章，防无界增长。
const qualityCache = new WeakMap<DatabaseSync, Map<string, { quality: QualityResult; noai: NoAiResult }>>()
const QUALITY_CACHE_MAX = 2000

function contentHash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `${text.length}:${h}`
}

export function analyzeNovelQuality(
  db: DatabaseSync,
  novelId: number,
  options: { chapter?: number } = {}
): NovelQualityReport {
  const rows = loadOrderedNovelChapters(db, novelId)
  let cache = qualityCache.get(db)
  if (!cache) {
    cache = new Map()
    qualityCache.set(db, cache)
  }
  const out: NovelQualityChapter[] = []
  const byLevel: Record<string, number> = {}
  for (let i = 0; i < rows.length; i++) {
    const number = i + 1
    if (options.chapter !== undefined && options.chapter !== number) continue
    const r = rows[i]
    const content = String(r.content ?? '')
    const key = `${novelId}:${r.id}:${contentHash(content)}`
    let res = cache.get(key)
    if (!res) {
      res = analyzeQuality(content)
      cache.set(key, res)
      if (cache.size > QUALITY_CACHE_MAX) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
    }
    out.push({ chapter: number, title: r.title, quality: res.quality, noai: res.noai })
    byLevel[res.noai.level] = (byLevel[res.noai.level] ?? 0) + 1
  }
  const avgNoAiScore = out.length ? Math.round(out.reduce((a, c) => a + c.noai.score, 0) / out.length) : 0
  const lines: string[] = [
    `AI 味/章节体检：${out.length} 章` + (options.chapter !== undefined ? `（第 ${options.chapter} 章）` : '') + `，平均 AI 味 ${avgNoAiScore} 分`
  ]
  for (const c of out) {
    lines.push('', `第 ${c.chapter} 章《${c.title || '未命名'}》`)
    lines.push(summarizeQuality({ quality: c.quality, noai: c.noai }).split('\n').map((l) => '  ' + l).join('\n'))
  }
  return { ok: true, novelId, checkedChapters: out.length, chapters: out, avgNoAiScore, byLevel, report: lines.join('\n') }
}
