/**
 * story/impactAnalysis.ts —— 设定变更影响分析 + retcon 补偿提案（P1，确定性、零模型、只读）。
 *
 * 借鉴 webnovel-writer 的 impact/retcon 流程：给一条拟定变更（如改主角目标/改某设定），
 * 找它会打到哪些已写章、事实账本与伏笔，并区分「追加一句过渡」还是「更正已落库事实」。
 * 只产提案，不改正文、不改账本。
 */
import type { DatabaseSync } from 'node:sqlite'

export interface ImpactChapterHit {
  chapter: number
  title: string
  terms: string[]
  excerpt: string
}

export interface RetconProposal {
  kind: 'append-clarification' | 'correct-ledger'
  target: string
  suggestion: string
}

export interface ImpactAnalysisResult {
  ok: boolean
  novelId: number
  change: string
  terms: string[]
  chapters: ImpactChapterHit[]
  facts: Array<{ id: number; content: string; terms: string[] }>
  foreshadows: Array<{ id: number; content: string; terms: string[] }>
  proposals: RetconProposal[]
  requiresRetcon: boolean
  report: string
}

export function analyzeImpact(
  db: DatabaseSync,
  novelId: number,
  input: { change: string; keywords?: string[]; maxChapters?: number }
): ImpactAnalysisResult {
  const change = String(input.change ?? '').trim()
  if (!change) {
    return { ok: false, novelId, change, terms: [], chapters: [], facts: [], foreshadows: [], proposals: [], requiresRetcon: false, report: '变更描述为空。' }
  }
  const termSet = new Set<string>()
  for (const k of input.keywords ?? []) {
    const t = String(k ?? '').trim()
    if (t.length >= 2 && t.length <= 30) termSet.add(t)
  }
  try {
    const names = db.prepare('SELECT name FROM character WHERE novel_id = ?').all(novelId) as unknown as Array<{ name: string }>
    for (const n of names) if (n.name && n.name.length >= 2 && change.includes(n.name)) termSet.add(n.name)
  } catch { /* ignore */ }
  if (termSet.size === 0) {
    for (const part of change.split(/[，。；：、\s,.;:!?！？()（）「」“”"']+/)) {
      if (part.length >= 2 && part.length <= 16) termSet.add(part)
    }
  }
  const terms = [...termSet].slice(0, 20)

  const rows = db
    .prepare(
      `SELECT c.id, c.title, c.content, c.summary FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id
       WHERE c.novel_id = ? AND c.content != '' ORDER BY COALESCE(v.order_index, 999999), c.id`
    )
    .all(novelId) as unknown as Array<{ id: number; title: string; content: string; summary: string }>
  const chapters: ImpactChapterHit[] = []
  for (let i = 0; i < rows.length; i++) {
    const content = String(rows[i].content ?? '')
    const hit = terms.filter((t) => content.includes(t) || String(rows[i].title ?? '').includes(t))
    if (hit.length) {
      const at = Math.min(...hit.map((t) => content.indexOf(t)).filter((x) => x >= 0))
      const from = Math.max(0, (Number.isFinite(at) ? at : 0) - 20)
      chapters.push({ chapter: i + 1, title: rows[i].title, terms: hit, excerpt: content.slice(from, from + 80) })
      if (chapters.length >= Math.max(1, input.maxChapters ?? 20)) break
    }
  }
  const facts = (db.prepare('SELECT id, content FROM fact WHERE novel_id = ? ORDER BY id').all(novelId) as unknown as Array<{ id: number; content: string }>)
    .map((f) => ({ ...f, terms: terms.filter((t) => String(f.content).includes(t)) }))
    .filter((f) => f.terms.length > 0)
  const foreshadows = (db.prepare('SELECT id, content FROM foreshadow WHERE novel_id = ? ORDER BY id').all(novelId) as unknown as Array<{ id: number; content: string }>)
    .map((f) => ({ ...f, terms: terms.filter((t) => String(f.content).includes(t)) }))
    .filter((f) => f.terms.length > 0)

  const proposals: RetconProposal[] = []
  for (const c of chapters.slice(0, 8)) {
    proposals.push({
      kind: 'append-clarification',
      target: `第${c.chapter}章《${c.title}》`,
      suggestion: `若保留已写内容：在本章或下一章补一句过渡交代变更缘由/代价（命中：${c.terms.join('、')}）`
    })
  }
  for (const f of facts.slice(0, 6)) {
    proposals.push({
      kind: 'correct-ledger',
      target: `fact#${f.id}`,
      suggestion: `已确认事实与变更冲突：更正或补记为「变更后新事实」（命中：${f.terms.join('、')}）`
    })
  }
  for (const f of foreshadows.slice(0, 6)) {
    proposals.push({
      kind: 'correct-ledger',
      target: `foreshadow#${f.id}`,
      suggestion: `伏笔受影响：调整回收方式或标记作废/延后（命中：${f.terms.join('、')}）`
    })
  }
  const requiresRetcon = chapters.length > 0 || facts.length > 0 || foreshadows.length > 0
  const lines = [
    `变更影响分析：「${change.slice(0, 80)}」`,
    `关键词：${terms.join('、') || '（无）'}`,
    `已写章命中 ${chapters.length} 章：`,
    ...chapters.slice(0, 10).map((c) => `  · 第${c.chapter}章《${c.title}》（${c.terms.join('、')}）：${c.excerpt.replace(/\s+/g, ' ')}`),
    `事实命中 ${facts.length} 条，伏笔命中 ${foreshadows.length} 条；补偿提案 ${proposals.length} 条。`,
    ...proposals.slice(0, 8).map((p) => `  · [${p.kind}] ${p.target}：${p.suggestion}`)
  ]
  return { ok: true, novelId, change, terms, chapters, facts, foreshadows, proposals, requiresRetcon, report: lines.join('\n') }
}
