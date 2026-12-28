/**
 * story/volumeSummary.ts —— 卷摘要候选（P1，确定性、零模型）。
 * 按卷收集已写章摘要/字数/未回收伏笔/在场角色，生成可由作者确认的卷摘要候选（只读）。
 */
import type { DatabaseSync } from 'node:sqlite'

export interface VolumeSummaryCandidate {
  title: string
  summary: string
  keyEvents: string[]
  openThreads: string[]
  characters: string[]
  notes: string[]
}

export interface VolumeSummaryResult {
  ok: boolean
  novelId: number
  volumeId: number
  volumeTitle: string
  chapterRange: [number, number] | null
  chapterCount: number
  chars: number
  candidate: VolumeSummaryCandidate
  sources: Array<{ chapter: number; title: string; summary: string }>
  report: string
}

export function buildVolumeSummaryCandidate(
  db: DatabaseSync,
  novelId: number,
  volumeId: number
): VolumeSummaryResult | null {
  const vol = db
    .prepare('SELECT id, title FROM volume WHERE id = ? AND novel_id = ?')
    .get(volumeId, novelId) as { id: number; title: string } | undefined
  if (!vol) return null

  const rows = db
    .prepare(
      `SELECT c.id, c.title, c.summary, c.content, v.order_index AS ord
       FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id
       WHERE c.novel_id = ? AND c.content != ''
       ORDER BY COALESCE(v.order_index, 999999), c.id`
    )
    .all(novelId) as unknown as Array<{ id: number; title: string; summary: string; content: string; ord: number }>
  const volOrd = db.prepare('SELECT order_index FROM volume WHERE id = ?').get(volumeId) as { order_index: number } | undefined
  const hits: Array<{ no: number; title: string; summary: string; content: string }> = []
  for (let i = 0; i < rows.length; i++) {
    if (Number(rows[i].ord) === Number(volOrd?.order_index ?? 0)) {
      hits.push({ no: i + 1, title: rows[i].title, summary: String(rows[i].summary ?? ''), content: String(rows[i].content ?? '') })
    }
  }
  const chars = hits.reduce((a, h) => a + (h.content.match(/[\u4e00-\u9fff]/g) ?? []).length, 0)
  const chapterRange: [number, number] | null = hits.length ? [hits[0].no, hits[hits.length - 1].no] : null
  const notes: string[] = []
  const missing = hits.filter((h) => !h.summary.trim())
  if (missing.length) notes.push(`有 ${missing.length} 章缺摘要：第 ${missing.slice(0, 8).map((m) => m.no).join('、')} 章`)
  if (!hits.length) notes.push('本卷尚无已写章节')

  const keyEvents = hits.filter((h) => h.summary.trim()).map((h) => `第${h.no}章《${h.title || '未命名'}》：${h.summary.trim()}`).slice(0, 30)
  const threads = db
    .prepare("SELECT content FROM foreshadow WHERE novel_id = ? AND status NOT IN ('paid', '已回收', 'resolved') ORDER BY id LIMIT 20")
    .all(novelId) as unknown as Array<{ content: string }>
  const openThreads = threads.map((t) => String(t.content).slice(0, 80))
  const names = db.prepare('SELECT name FROM character WHERE novel_id = ? ORDER BY id').all(novelId) as unknown as Array<{ name: string }>
  const joined = hits.map((h) => h.content).join('\n')
  const characters = names.map((n) => n.name).filter((n) => n && joined.includes(n)).slice(0, 20)

  const title = vol.title || '未命名卷'
  const summary = hits.length
    ? `${title}（第 ${chapterRange![0]}–${chapterRange![1]} 章，共 ${hits.length} 章 / ${chars} 汉字）：${hits.slice(0, 3).map((h) => h.summary.trim() || h.title || `第${h.no}章`).join('；')}${hits.length > 3 ? `；……共 ${hits.length} 章` : ''}`
    : `${title}：尚无已写章节。`
  const candidate: VolumeSummaryCandidate = { title, summary, keyEvents, openThreads, characters, notes }
  const lines = [
    `卷摘要候选：《${title}》${chapterRange ? `第 ${chapterRange[0]}–${chapterRange[1]} 章` : '尚无章节'}，${hits.length} 章 / ${chars} 汉字`,
    summary,
    '',
    '关键事件：',
    ...keyEvents.slice(0, 12).map((e) => `  · ${e}`),
    ...(openThreads.length ? ['未回收伏笔（候选可提及，不要剧透）：', ...openThreads.slice(0, 8).map((t) => `  · ${t}`)] : []),
    ...(characters.length ? [`在场角色：${characters.join('、')}`] : []),
    ...(notes.length ? ['注意：', ...notes.map((n) => `  · ${n}`)] : [])
  ]
  return {
    ok: true, novelId, volumeId, volumeTitle: title, chapterRange, chapterCount: hits.length, chars,
    candidate,
    sources: hits.map((h) => ({ chapter: h.no, title: h.title, summary: h.summary })),
    report: lines.join('\n')
  }
}
