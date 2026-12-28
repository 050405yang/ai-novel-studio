/**
 * consistency/relationGraph.ts —— 人物关系图谱（供专用关系图界面）。
 *
 * 输入：analyzeNovelRelation（mode=all）的关系结果（共现 pairs/cast + 态度 attitudePairs + 称谓 appellations）；
 * 输出：节点（出场体量/别名/称谓漂移）+ 边（共现章数/热度趋势/态度四维/标签/证据）+ 关系链（强关系串联）。
 * 只读、零模型、纯确定性（可在前端聚焦/按章截止复用同一结构）。
 * 界面学习参考（GitHub）：novel-character-map（交互图谱）、storygraph（人物关系网+势力/时间线）、
 * Character-Relationship-Map（按阅读进度的剧透安全）、AI Novel Diagnosis Desk（带原文坐标）。
 */
import type { RelationResult, AttitudePair, AppellationRow, CastRow } from './relation'

export interface RelationGraphNode {
  name: string
  mentions: number
  chapters: number
  firstChapter: number
  lastChapter: number
  density: number
  partners: number
  topPartner: string | null
  aliasCount: number
  /** 称谓漂移（>0 趋亲近，<0 趋疏远；无序列为 0） */
  appellationShift: number
  appellationLabel: string
}

export interface RelationGraphEdge {
  id: string
  a: string
  b: string
  chapters: number
  windows: number
  firstChapter: number
  lastChapter: number
  heat: number
  trendLabel: string
  attitude: {
    trust: number
    affection: number
    hostility: number
    ambiguity: number
    powerGap: number
    tags: string[]
  } | null
  labels: string[]
  strength: number
  evidence: Array<{ chapter: number | null; text: string }>
}

export interface RelationGraphChain {
  nodes: string[]
  edgeIds: string[]
  weight: number
  label: string
}

export interface RelationGraphResult {
  ok: boolean
  nodes: RelationGraphNode[]
  edges: RelationGraphEdge[]
  chains: RelationGraphChain[]
  checkedChapters: number
  truncated: boolean
  message?: string
}

const TAG_LABEL: Record<string, string> = {
  high_trust_high_hostility: '高信任·高敌意',
  high_affection_high_hostility: '高亲近·高敌意',
  high_ambiguity_with_extreme_signal: '高模糊·信号极端'
}

function edgeId(a: string, b: string): string {
  return a <= b ? `${a}|${b}` : `${b}|${a}`
}

function trendOf(heat: number): string {
  if (!Number.isFinite(heat) || heat === 0) return '后段无共现'
  if (heat >= 1.6) return '升温'
  if (heat <= 0.6) return '降温'
  return '平稳'
}

function attitudeLabels(peak: AttitudePair['peak'], tags: string[]): string[] {
  const out: string[] = []
  for (const t of tags) out.push(TAG_LABEL[t] ?? t)
  if (peak.hostility >= 7) out.push('敌对')
  else if (peak.affection >= 7 && peak.trust >= 6) out.push('亲近/信任')
  else if (peak.trust >= 7) out.push('信任')
  else if (peak.ambiguity >= 6) out.push('暧昧/立场模糊')
  if (peak.power >= 3) out.push('权力落差')
  return out
}

function computeStrength(chapters: number, windows: number, peak: AttitudePair['peak'] | null): number {
  let score = chapters * 8 + Math.min(20, windows * 1.5)
  if (peak) {
    score += Math.max(0, peak.affection - 5) * 4 + Math.max(0, peak.trust - 5) * 3 + peak.hostility * 3 + Math.max(0, peak.ambiguity - 3) * 2
  }
  return Math.max(1, Math.min(100, Math.round(score)))
}

export function buildRelationGraph(
  report: (Partial<RelationResult> & { checkedChapters?: number }) | null | undefined,
  options: { maxNodes?: number; maxEdges?: number } = {}
): RelationGraphResult {
  const maxNodes = Math.max(2, Math.min(60, Number(options.maxNodes) || 16))
  const maxEdges = Math.max(1, Math.min(120, Number(options.maxEdges) || 40))
  const checkedChapters = Number(report?.checkedChapters ?? 0) || 0
  if (!report || report.ok === false) {
    return {
      ok: true, nodes: [], edges: [], chains: [], checkedChapters, truncated: false,
      message: report?.report || '没有可分析的关系数据（需要先写正文，或角色名单不足）'
    }
  }
  const chars = Array.isArray(report.characters) ? report.characters : []
  const castRows = Array.isArray(report.cast) ? report.cast : []
  const castByName = new Map<string, CastRow>()
  for (const c of castRows) if (c?.name) castByName.set(c.name, c)
  const attRows = Array.isArray(report.attitudePairs) ? report.attitudePairs : []
  const attByKey = new Map<string, AttitudePair>()
  for (const p of attRows) if (p?.a && p?.b) attByKey.set(edgeId(p.a, p.b), p)
  const appRows = Array.isArray(report.appellations) ? report.appellations : []
  const appByName = new Map<string, AppellationRow>()
  for (const a of appRows) if (a?.name) appByName.set(a.name, a)
  const pairRows = Array.isArray(report.pairs) ? report.pairs : []
  const appeared = new Set<string>()
  for (const c of castRows) if (c?.name) appeared.add(c.name)
  for (const p of pairRows) { if (p?.a) appeared.add(p.a); if (p?.b) appeared.add(p.b) }
  for (const p of attRows) { if (p?.a) appeared.add(p.a); if (p?.b) appeared.add(p.b) }

  // 节点：优先 characters（名册），再补 cast 里出现但未入 characters 的角色
  const nodeMap = new Map<string, RelationGraphNode>()
  const addNode = (name: string, info: { mentions?: number; chapters?: number; firstChapter?: number; lastChapter?: number; density?: number; partners?: number; topPartner?: string | null; aliasCount?: number } = {}): void => {
    if (!name || nodeMap.has(name)) return
    const c = castByName.get(name)
    const app = appByName.get(name)
    const shift = app ? Number(app.shift ?? 0) : 0
    nodeMap.set(name, {
      name,
      mentions: Number(c?.mentions ?? info.mentions ?? 0),
      chapters: Number(info.chapters ?? c?.chapters ?? 0),
      firstChapter: Number(info.firstChapter ?? c?.firstChapter ?? 0),
      lastChapter: Number(info.lastChapter ?? c?.lastChapter ?? 0),
      density: Number(info.density ?? c?.density ?? 0),
      partners: Number(info.partners ?? c?.partners ?? 0),
      topPartner: info.topPartner ?? c?.topPartner ?? null,
      aliasCount: Number(info.aliasCount ?? 0),
      appellationShift: shift,
      appellationLabel: !app || Math.abs(shift) < 0.5 ? '' : shift > 0 ? `称谓趋亲近（${app.early}→${app.late}）` : `称谓趋疏远（${app.early}→${app.late}）`
    })
  }
  for (const c of chars) {
    if (!c?.name) continue
    addNode(c.name, { mentions: c.mentions, aliasCount: Array.isArray(c.aliases) ? c.aliases.length : 0 })
  }
  for (const c of castRows) addNode(c.name)

  // 未在前 N 章正文出现（按章截止时尚未登场）的角色不进图，避免剧透/空节点
  let nodes = [...nodeMap.values()]
    .filter((n) => appeared.has(n.name) && (n.chapters > 0 || n.mentions > 0))
    .sort((a, b) => b.chapters - a.chapters || b.mentions - a.mentions || a.name.localeCompare(b.name))
  const truncated = nodes.length > maxNodes
  nodes = nodes.slice(0, maxNodes)
  const allowed = new Set(nodes.map((n) => n.name))

  const edgeMap = new Map<string, RelationGraphEdge>()
  const mergePair = (p: {
    a?: string; b?: string; chapters?: number; windows?: number; firstChapter?: number; lastChapter?: number
    heat?: number; evidence?: string | null | unknown[]
  }): RelationGraphEdge | null => {
    if (!p.a || !p.b || p.a === p.b) return null
    if (!allowed.has(p.a) || !allowed.has(p.b)) return null
    const id = edgeId(p.a, p.b)
    let e = edgeMap.get(id)
    if (!e) {
      e = {
        id, a: p.a <= p.b ? p.a : p.b, b: p.a <= p.b ? p.b : p.a,
        chapters: 0, windows: 0, firstChapter: 0, lastChapter: 0, heat: 1, trendLabel: '平稳',
        attitude: null, labels: [], strength: 1, evidence: []
      }
      edgeMap.set(id, e)
    }
    if (p.chapters !== undefined) e.chapters = Math.max(e.chapters, Number(p.chapters) || 0)
    if (p.windows !== undefined) e.windows = Math.max(e.windows, Number(p.windows) || 0)
    if (p.firstChapter) e.firstChapter = e.firstChapter ? Math.min(e.firstChapter, p.firstChapter) : p.firstChapter
    if (p.lastChapter) e.lastChapter = Math.max(e.lastChapter, p.lastChapter)
    if (typeof p.heat === 'number') { e.heat = p.heat; e.trendLabel = trendOf(p.heat) }
    if (typeof p.evidence === 'string' && p.evidence && e.evidence.length < 3) e.evidence.push({ chapter: null, text: p.evidence.slice(0, 80) })
    return e
  }
  for (const p of pairRows) mergePair(p)
  for (const att of attRows) {
    const e = mergePair(att)
    if (!e) continue
    e.attitude = {
      trust: att.peak.trust, affection: att.peak.affection, hostility: att.peak.hostility,
      ambiguity: att.peak.ambiguity, powerGap: att.peak.power, tags: [...(att.tags ?? [])]
    }
    for (const ev of att.evidence ?? []) {
      if (e.evidence.length < 3 && ev?.text) e.evidence.push({ chapter: ev.chapter ?? null, text: String(ev.text).slice(0, 80) })
    }
  }
  const edges = [...edgeMap.values()].map((e) => {
    const labels = e.attitude
      ? attitudeLabels({
        trust: e.attitude.trust, affection: e.attitude.affection, hostility: e.attitude.hostility,
        ambiguity: e.attitude.ambiguity, windows: 0, conflict: 0, power: e.attitude.powerGap, at: 0
      }, e.attitude.tags)
      : []
    if (e.trendLabel !== '平稳') labels.push(e.trendLabel)
    if (labels.length === 0) labels.push(e.chapters > 0 ? '同场共现' : '弱关联')
    return {
      ...e,
      labels: [...new Set(labels)],
      strength: computeStrength(e.chapters, e.windows, e.attitude ? ({
        trust: e.attitude.trust, affection: e.attitude.affection, hostility: e.attitude.hostility,
        ambiguity: e.attitude.ambiguity, windows: 0, conflict: 0, power: e.attitude.powerGap, at: 0
      }) : null)
    }
  }).sort((x, y) => y.strength - x.strength || y.chapters - x.chapters || x.id.localeCompare(y.id)).slice(0, maxEdges)

  // 关系链：用强边串 3 人链（优先），不足则回落到 2 人强关系
  const chains: RelationGraphChain[] = []
  const seenChain = new Set<string>()
  const adj = new Map<string, RelationGraphEdge[]>()
  for (const e of edges) {
    if (!adj.has(e.a)) adj.set(e.a, [])
    if (!adj.has(e.b)) adj.set(e.b, [])
    adj.get(e.a)!.push(e)
    adj.get(e.b)!.push(e)
  }
  for (const e of edges) {
    if (chains.length >= 8) break
    for (const [mid, other] of [[e.a, e.b], [e.b, e.a]] as Array<[string, string]>) {
      let next: RelationGraphEdge | null = null
      let third = ''
      for (const x of adj.get(mid) ?? []) {
        if (x.id === e.id) continue
        const t = x.a === mid ? x.b : x.a
        if (t === other) continue
        next = x
        third = t
        break
      }
      if (!next) continue
      const nodesKey = [other, mid, third].sort().join('|')
      if (seenChain.has(nodesKey)) continue
      seenChain.add(nodesKey)
      chains.push({
        nodes: [other, mid, third], edgeIds: [e.id, next.id],
        weight: Math.round((e.strength + next.strength) / 2),
        label: `${other} —${e.labels[0] ?? '交集'}→ ${mid} —${next.labels[0] ?? '交集'}→ ${third}`
      })
      break
    }
  }
  if (chains.length === 0) {
    for (const e of edges.slice(0, 6)) {
      chains.push({
        nodes: [e.a, e.b], edgeIds: [e.id], weight: e.strength,
        label: `${e.a} —${e.labels[0] ?? '交集'}→ ${e.b}`
      })
    }
  }

  return { ok: true, nodes, edges, chains, checkedChapters, truncated }
}
