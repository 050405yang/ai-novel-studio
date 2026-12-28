/**
 * story/storyGraph.ts —— 故事图谱（实体 / 关系 / 证据 / 章号；只读、零模型）。
 *
 * 对照 StoryGraph 类项目的「实体-关系-证据」双视角思想，用当前 SQLite 数据确定性地构图：
 *   节点：character（名册角色）、chapter（已写章，带章号）、foreshadow（伏笔）、fact（已确认事实）、faction（势力）
 *   边：appears_in（角色→章节）、cooccurs（角色×角色，按同章出现）、foreshadow_in / fact_in（→章节）、
 *       involves（势力→章节，按正文提及）
 * 证据：每条边带 chapters 与最多 2 条 {chapter, quote} 原句。支持 chapter 参数截取前 N 个已写章（防剧透）。
 */
import type { DatabaseSync } from 'node:sqlite'
import { loadOrderedNovelChapters } from '../consistency/novelChapters'

export type StoryNodeKind = 'character' | 'chapter' | 'foreshadow' | 'fact' | 'faction'
export type StoryEdgeKind = 'appears_in' | 'cooccurs' | 'foreshadow_in' | 'fact_in' | 'involves'

export interface StoryGraphNode {
  id: string
  kind: StoryNodeKind
  label: string
  chapter?: number
  mentions?: number
  status?: string
}

export interface StoryGraphEvidence {
  chapter: number
  quote: string
}

export interface StoryGraphEdge {
  id: string
  source: string
  target: string
  kind: StoryEdgeKind
  weight: number
  chapters: number[]
  evidence: StoryGraphEvidence[]
}

export interface StoryGraphResult {
  ok: true
  novelId: number
  chapter: number
  truncated: boolean
  nodes: StoryGraphNode[]
  edges: StoryGraphEdge[]
  stats: { characters: number; chapters: number; foreshadows: number; facts: number; factions: number; edges: number }
}

export interface StoryGraphInput {
  novelId: number
  characters: string[]
  chapters: Array<{ id: number; number: number; title: string; text: string }>
  foreshadows: Array<{ id: number; content: string; status: string; chapterId: number | null }>
  facts: Array<{ id: number; content: string; chapterId: number | null }>
  factions: Array<{ name: string; desc: string }>
  options?: { chapter?: number; maxNodes?: number; maxEdges?: number }
}

function clip(s: string, n = 36): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n)}…` : t
}

function quoteAround(text: string, term: string, width = 26): string {
  const at = text.indexOf(term)
  if (at < 0) return ''
  const from = Math.max(0, at - width)
  const to = Math.min(text.length, at + term.length + width)
  return `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${to < text.length ? '…' : ''}`
}

/** 纯函数构图（给定数据；便于单测与复用）。 */
export function buildStoryGraph(input: StoryGraphInput): StoryGraphResult {
  const opts = input.options ?? {}
  const maxNodes = Math.max(2, Math.min(500, Number(opts.maxNodes) || 160))
  const maxEdges = Math.max(1, Math.min(1000, Number(opts.maxEdges) || 200))
  const allChapters = input.chapters ?? []
  const cut = opts.chapter !== undefined && Number.isFinite(opts.chapter) && opts.chapter > 0
  const wanted = cut ? Math.min(allChapters.length, Math.floor(Number(opts.chapter))) : allChapters.length
  const chapters = allChapters.slice(0, wanted)
  const chapterNoById = new Map(allChapters.map((c) => [c.id, c.number]))
  const truncated = allChapters.length > chapters.length || (input.characters?.length ?? 0) > maxNodes

  const nodes: StoryGraphNode[] = []
  const edges: StoryGraphEdge[] = []
  const edgeMap = new Map<string, StoryGraphEdge>()
  const pushEdge = (source: string, target: string, kind: StoryEdgeKind, chapter: number, term: string, text: string): void => {
    const id = `${kind}:${source}->${target}`
    let edge = edgeMap.get(id)
    if (!edge) {
      edge = { id, source, target, kind, weight: 0, chapters: [], evidence: [] }
      edgeMap.set(id, edge)
      edges.push(edge)
    }
    edge.weight += 1
    if (!edge.chapters.includes(chapter)) edge.chapters.push(chapter)
    if (edge.evidence.length < 2 && term) {
      const quote = quoteAround(text, term)
      if (quote) edge.evidence.push({ chapter, quote })
    }
  }

  // 角色节点 + appears_in
  const charNames = [...new Set((input.characters ?? []).map((n) => String(n ?? '').trim()).filter(Boolean))]
  const presentChars: string[] = []
  for (const name of charNames.slice(0, maxNodes)) {
    let mentions = 0
    const first: number[] = []
    for (const ch of chapters) {
      const count = ch.text.split(name).length - 1
      if (count <= 0) continue
      mentions += count
      pushEdge(`char:${name}`, `ch:${ch.id}`, 'appears_in', ch.number, name, ch.text)
      if (first.length < 2) first.push(ch.number)
    }
    nodes.push({ id: `char:${name}`, kind: 'character', label: name, mentions, chapter: first[0], status: 'roster' })
    if (mentions > 0) presentChars.push(name)
  }

  // 章节节点
  for (const ch of chapters) {
    nodes.push({ id: `ch:${ch.id}`, kind: 'chapter', label: `第${ch.number}章 ${ch.title || '未命名'}`, chapter: ch.number })
  }

  // 角色共现（同章均出现 → cooccurs）
  const topChars = presentChars.slice(0, 30)
  for (let i = 0; i < topChars.length; i++) {
    for (let j = i + 1; j < topChars.length; j++) {
      const a = topChars[i]
      const b = topChars[j]
      for (const ch of chapters) {
        if (!ch.text.includes(a) || !ch.text.includes(b)) continue
        pushEdge(`char:${a}`, `char:${b}`, 'cooccurs', ch.number, a, ch.text)
      }
    }
  }

  // 伏笔 / 事实（按章号挂边；chapter_id 不在截取范围则不挂，避免剧透）
  for (const f of input.foreshadows ?? []) {
    const no = f.chapterId ? chapterNoById.get(f.chapterId) : undefined
    if (no === undefined || no > wanted) continue
    const id = `fs:${f.id}`
    nodes.push({ id, kind: 'foreshadow', label: clip(f.content || `伏笔#${f.id}`), chapter: no, status: f.status })
    pushEdge(id, `ch:${f.chapterId}`, 'foreshadow_in', no, '', '')
  }
  for (const f of input.facts ?? []) {
    const no = f.chapterId ? chapterNoById.get(f.chapterId) : undefined
    if (no === undefined || no > wanted) continue
    const id = `fact:${f.id}`
    nodes.push({ id, kind: 'fact', label: clip(f.content || `事实#${f.id}`), chapter: no })
    pushEdge(id, `ch:${f.chapterId}`, 'fact_in', no, '', '')
  }
  // 势力节点 + involves（正文提及势力名）
  for (const fac of (input.factions ?? []).slice(0, Math.max(1, Math.floor(maxNodes / 4)))) {
    const name = String(fac.name ?? '').trim()
    if (!name) continue
    const id = `faction:${name}`
    nodes.push({ id, kind: 'faction', label: name, status: clip(fac.desc ?? '', 48) })
    for (const ch of chapters) {
      if (!ch.text.includes(name)) continue
      pushEdge(id, `ch:${ch.id}`, 'involves', ch.number, name, ch.text)
    }
  }

  // 边排序（权重降序→章号）；限制数量不破坏节点完整性
  edges.sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id))
  const keptEdges = edges.slice(0, maxEdges)
  const keptNodeIds = new Set<string>()
  for (const e of keptEdges) { keptNodeIds.add(e.source); keptNodeIds.add(e.target) }
  const keptNodes = nodes.filter((n) => keptNodeIds.has(n.id) || n.kind === 'character' || n.kind === 'chapter').slice(0, maxNodes)

  const stats = {
    characters: nodes.filter((n) => n.kind === 'character').length,
    chapters: chapters.length,
    foreshadows: nodes.filter((n) => n.kind === 'foreshadow').length,
    facts: nodes.filter((n) => n.kind === 'fact').length,
    factions: nodes.filter((n) => n.kind === 'faction').length,
    edges: keptEdges.length
  }
  return { ok: true, novelId: input.novelId, chapter: chapters.length, truncated: truncated || keptNodes.length < nodes.length, nodes: keptNodes, edges: keptEdges, stats }
}

/** 从 Studio 数据库读取并构图（只读；按卷序→章序）。 */
export function buildNovelStoryGraph(
  db: DatabaseSync,
  novelId: number,
  options: { chapter?: number; maxNodes?: number; maxEdges?: number } = {}
): StoryGraphResult {
  const rows = loadOrderedNovelChapters(db, novelId).map((r, i) => ({ id: Number(r.id), number: i + 1, title: r.title, text: String(r.content ?? '') }))
  const characters = (db.prepare('SELECT name FROM character WHERE novel_id = ? ORDER BY id').all(novelId) as unknown as Array<{ name: string }>).map((r) => r.name)
  const foreshadows = (db.prepare("SELECT id, content, status, chapter_id AS chapterId FROM foreshadow WHERE novel_id = ? ORDER BY id").all(novelId) as unknown as Array<{ id: number; content: string; status: string; chapterId: number | null }>)
  const facts = (db.prepare('SELECT id, content, chapter_id AS chapterId FROM fact WHERE novel_id = ? AND confirmed = 1 ORDER BY id').all(novelId) as unknown as Array<{ id: number; content: string; chapterId: number | null }>)
  let factions: Array<{ name: string; desc: string }> = []
  try {
    const world = db.prepare('SELECT factions_json FROM world WHERE novel_id = ?').get(novelId) as { factions_json: string } | undefined
    const raw = JSON.parse(world?.factions_json || '[]') as unknown
    if (Array.isArray(raw)) factions = raw.map((f) => {
      const o = (f ?? {}) as Record<string, unknown>
      return { name: String(o.name ?? o.faction ?? ''), desc: String(o.desc ?? o.description ?? '') }
    }).filter((f) => f.name)
  } catch { factions = [] }
  return buildStoryGraph({ novelId, characters, chapters: rows, foreshadows, facts, factions, options })
}
