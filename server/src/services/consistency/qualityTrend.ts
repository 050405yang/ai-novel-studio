// 参考能力核验补齐（D172）：质量趋势（clean-room 自写）
// 每章：字数 vs 篇幅目标 / 是否达标 / AI 味分 / 未处置审读数 / 未裁决阻断 / 阶段；卷级汇总。
// 零模型、只读；复用现有确定性质量引擎（AI 味分项 + 章节体检口径与全书体检一致）。
import type { DatabaseSync } from 'node:sqlite'
import { analyzeQuality } from './quality/engine'
import { getLengthPolicy } from '../bookCore/contracts'

export interface TrendChapterPoint {
  chapterId: number
  chapterNo: number
  title: string
  stage: string
  words: number
  target: number
  min: number
  max: number
  lengthStatus: 'empty' | 'low' | 'ok' | 'high'
  deltaToTarget: number
  aiScore: number | null
  aiLevel: string | null
  openFindings: number
  openBlocking: number
}

export interface QualityTrend {
  ok: boolean
  novelId: number
  policy: { target: number; min: number; max: number; source: string }
  chapters: TrendChapterPoint[]
  summary: {
    total: number
    written: number
    onTarget: number
    onTargetRate: number
    avgWords: number
    avgAiScore: number | null
    openFindings: number
    openBlocking: number
  }
  byVolume: Array<{ volumeId: number | null; title: string; chapters: number; written: number; avgWords: number; onTargetRate: number }>
}

function hanCount(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) ?? []).length
}

export function buildQualityTrend(db: DatabaseSync, novelId: number): QualityTrend {
  const policy = getLengthPolicy(db, novelId)
  const rows = db
    .prepare(
      `SELECT c.id, c.title, c.stage, c.content, c.volume_id, COALESCE(v.order_index, 999999) AS ord
       FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id
       WHERE c.novel_id = ? ORDER BY ord, c.id`
    )
    .all(novelId) as Array<{ id: number; title: string; stage: string; content: string; volume_id: number | null; ord: number }>

  const findingRows = db
    .prepare(
      `SELECT chapter_id,
              SUM(CASE WHEN disposition = 'pending' THEN 1 ELSE 0 END) AS open_all,
              SUM(CASE WHEN disposition = 'pending' AND blocking = 1 THEN 1 ELSE 0 END) AS open_blocking
       FROM review_finding WHERE novel_id = ? AND chapter_id IS NOT NULL GROUP BY chapter_id`
    )
    .all(novelId) as Array<{ chapter_id: number; open_all: number; open_blocking: number }>
  const findingMap = new Map(findingRows.map((r) => [Number(r.chapter_id), r]))

  const chapters: TrendChapterPoint[] = []
  let written = 0
  let onTarget = 0
  let wordsSum = 0
  let aiSum = 0
  let aiN = 0
  let openFindings = 0
  let openBlocking = 0
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    const content = String(r.content ?? '')
    const isWritten = content.trim().length > 0
    const words = isWritten ? hanCount(content) : 0
    let lengthStatus: TrendChapterPoint['lengthStatus'] = 'empty'
    if (isWritten) {
      if (words < policy.min) lengthStatus = 'low'
      else if (words > policy.max) lengthStatus = 'high'
      else lengthStatus = 'ok'
      written += 1
      wordsSum += words
      if (lengthStatus === 'ok') onTarget += 1
    }
    let aiScore: number | null = null
    let aiLevel: string | null = null
    if (isWritten) {
      const q = analyzeQuality(content)
      aiScore = q.noai.score
      aiLevel = q.noai.level
      aiSum += aiScore
      aiN += 1
    }
    const fm = findingMap.get(Number(r.id))
    const open = Number(fm?.open_all ?? 0)
    const block = Number(fm?.open_blocking ?? 0)
    openFindings += open
    openBlocking += block
    chapters.push({
      chapterId: Number(r.id), chapterNo: i + 1, title: r.title || `第${i + 1}章`, stage: String(r.stage ?? 'planned'),
      words, target: policy.target, min: policy.min, max: policy.max, lengthStatus,
      deltaToTarget: words - policy.target, aiScore, aiLevel, openFindings: open, openBlocking: block
    })
  }

  // 卷级汇总
  const volRows = db.prepare('SELECT id, title FROM volume WHERE novel_id = ? ORDER BY order_index, id').all(novelId) as Array<{ id: number; title: string }>
  const byVolume = volRows.map((v, idx) => {
    const list = rows.map((r, i) => ({ r, i })).filter((x) => x.r.volume_id === v.id)
    const writtenCh = list.filter((x) => String(x.r.content ?? '').trim().length > 0)
    const wSum = writtenCh.reduce((a, x) => a + hanCount(String(x.r.content)), 0)
    const okN = writtenCh.filter((x) => {
      const w = hanCount(String(x.r.content))
      return w >= policy.min && w <= policy.max
    }).length
    void idx
    return {
      volumeId: v.id, title: v.title || `卷 #${v.id}`, chapters: list.length, written: writtenCh.length,
      avgWords: writtenCh.length ? Math.round(wSum / writtenCh.length) : 0,
      onTargetRate: writtenCh.length ? Math.round((okN / writtenCh.length) * 100) : 0
    }
  })

  return {
    ok: true, novelId,
    policy: { target: policy.target, min: policy.min, max: policy.max, source: policy.source },
    chapters,
    summary: {
      total: chapters.length, written, onTarget,
      onTargetRate: written ? Math.round((onTarget / written) * 100) : 0,
      avgWords: written ? Math.round(wordsSum / written) : 0,
      avgAiScore: aiN ? Math.round(aiSum / aiN) : null,
      openFindings, openBlocking
    },
    byVolume
  }
}
