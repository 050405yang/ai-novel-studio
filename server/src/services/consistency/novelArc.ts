/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/novelArc.ts —— 从 Studio 数据库读章节与伏笔，跑长程结构体检（只读）。
 *
 * P4 迁移：DSH arc（strand / tension / presence / threads 汇总为全景）落到 Studio。
 * 章节的可选输入：章节行若带 strand/tension 字段则直接采用；否则：
 *   - tension 由章节正文按 measureTension 现场算；
 *   - strand 没有来源（book 里没有线别标注），用 `strands` 入参给；
 *   - 在场用 character 表名单按正文提及判定；
 *   - 伏笔复用 foreshadow 表（同 novelForeshadow 的解析）。
 */
import type { DatabaseSync } from 'node:sqlite'
import { analyzeStrands, summarizeStrands, type StrandInputRow } from './arc/strand'
import { analyzeTension, summarizeTension, type TensionRow } from './arc/tension'
import { analyzePresence, summarizePresence } from './arc/voice'
import { prescribe, type PrescriptionItem } from './arc/prescribe'
import { analyzeNovelForeshadow } from './novelForeshadow'
import { loadOrderedNovelChapters, type OrderedChapter } from './novelChapters'
import type { ThreadsResult as ForeshadowThreads } from './foreshadow'
import { summarizeThreads } from './foreshadow'

export interface ArcResult {
  novelId: number
  checkedChapters: number
  strands: ReturnType<typeof analyzeStrands> | null
  tension: ReturnType<typeof analyzeTension>
  presence: ReturnType<typeof analyzePresence>
  threads: ForeshadowThreads | null
  /** 全书结构处方（把四路体检翻成「接下来几章做什么」，每条带数字依据与章范围） */
  prescription: PrescriptionItem[]
  /** 判定：BLOCK 有硬伤 / WARN 有告警 / PASS 无硬伤告警（仅提示或全净） */
  acceptance: 'BLOCK' | 'WARN' | 'PASS'
  counts: { BLOCK: number; WARN: number; INFO: number }
  report: string
}

export function analyzeNovelArc(
  db: DatabaseSync,
  novelId: number,
  options: {
    strands?: StrandInputRow[]
    characters?: string[]
    protagonist?: string
    absenceLimit?: number
    leadAbsenceLimit?: number
    currentChapter?: number
    /** 复用调用方已加载的章节行（见 novelTimeline） */
    rows?: OrderedChapter[]
  } = {}
): ArcResult {
  const rows = options.rows ?? loadOrderedNovelChapters(db, novelId)
  const chapters = rows.map((r, i) => ({ chapter: i + 1, text: r.content }))

  let characters = options.characters
  if (!characters) {
    try {
      const rowsC = db.prepare('SELECT name FROM character WHERE novel_id = ? ORDER BY id').all(novelId) as unknown as Array<{ name: string }>
      characters = rowsC.map((c) => c.name).filter(Boolean)
    } catch {
      characters = []
    }
  }
  const current = options.currentChapter ?? chapters.length

  const strandInput = options.strands ?? []
  const strands = strandInput.length ? analyzeStrands({ chapters: strandInput, currentChapter: current }) : null

  const tension = analyzeTension({ chapters: chapters as TensionRow[], currentChapter: current })

  const presence = analyzePresence({
    chapters: chapters as Array<{ chapter?: unknown; text?: unknown }>,
    characters,
    protagonist: options.protagonist,
    absenceLimit: options.absenceLimit,
    leadAbsenceLimit: options.leadAbsenceLimit,
    currentChapter: current,
  })

  // 伏笔：复用 foreshadow 表（有则算；没有就 null）
  let threads: ForeshadowThreads | null = null
  try {
    const fsRows = db.prepare('SELECT id FROM foreshadow WHERE novel_id = ? ORDER BY id').all(novelId) as unknown as Array<{ id: number }>
    if (fsRows.length) threads = analyzeNovelForeshadow(db, novelId, { currentChapter: current })
  } catch {
    threads = null
  }

  // 处方（panorama）：把四路体检翻成带数字依据的结构建议
  const prescription = prescribe({ strands, tension, presence, threads, current, horizon: 5 })
  const allIssues: Array<{ level?: string }> = [
    ...(strands?.ok ? strands.violations : []),
    ...(tension.ok ? tension.violations : []),
    ...(presence.ok ? presence.problems : []),
    ...(threads?.ok ? threads.problems : []),
  ]
  const counts = { BLOCK: 0, WARN: 0, INFO: 0 } as { BLOCK: number; WARN: number; INFO: number }
  for (const i of allIssues) {
    const lv = String(i.level ?? '').toUpperCase()
    if (lv === 'BLOCK') counts.BLOCK += 1
    else if (lv === 'WARN') counts.WARN += 1
    else counts.INFO += 1
  }
  const acceptance: ArcResult['acceptance'] = counts.BLOCK > 0 ? 'BLOCK' : counts.WARN > 0 ? 'WARN' : 'PASS'
  const LEVEL_LABEL: Record<string, string> = { BLOCK: '硬伤', WARN: '告警', INFO: '提示' }

  const reportParts = [
    `全书结构体检（第 1–${chapters.length} 章，当前第 ${current} 章）`,
    '',
    '一、线束',
    strands?.ok ? summarizeStrands(strands) : '  无线别数据',
    '',
    '二、张力',
    tension.ok ? summarizeTension(tension) : '  无张力数据',
    '',
    '三、人物',
    presence.ok ? summarizePresence(presence) : '  无人物数据',
  ]
  if (threads) reportParts.push('', '四、伏笔', summarizeThreads(threads))
  reportParts.push('', `五、处方（结构建议，依据见括号；共 ${prescription.length} 条）`)
  if (!prescription.length) reportParts.push('  这一段没有结构性缺口。')
  prescription.forEach((p, i) => {
    reportParts.push(`  ${i + 1}. [${LEVEL_LABEL[p.level] ?? p.level}] ${p.action}（${p.why}；第 ${p.window[0]}–${p.window[1]} 章）`)
  })
  reportParts.push('', `判定：${acceptance}（硬伤 ${counts.BLOCK} / 告警 ${counts.WARN} / 提示 ${counts.INFO}）`)

  return {
    novelId,
    checkedChapters: chapters.length,
    strands,
    tension,
    presence,
    threads,
    prescription,
    acceptance,
    counts,
    report: reportParts.join('\n'),
  }
}
