// 参考能力核验补齐（D172）：写前预检 + 章节状态校准（clean-room 自写）
// 把「未确认细纲 / 篇幅未配置 / 占位符残留 / 别名歧义 / 契约留白 / 未裁决阻断项」集中成一份可执行清单，
// 并按事实推导章节当前阶段与「下一步唯一动作」。零模型、只读、可重复调用。
import type { DatabaseSync } from 'node:sqlite'
import { getChapterStage, type ChapterStage, type StageHistoryEntry } from './stage'
import { getChapterOutline } from '../bookCore/structures'
import { getLengthPolicy, listContractParts } from '../bookCore/contracts'
import { countUnresolvedBlocking } from '../consistency/reviewFindings'
import { syncAliasCandidates } from './aliasQueue'

export type PrecheckLevel = 'block' | 'warn' | 'info'
export type ChapterTab = 'write' | 'check' | 'versions' | 'materials'

export interface PrecheckItem {
  code: string
  level: PrecheckLevel
  message: string
  fixHint: string
  tab: ChapterTab
}

export interface NextAction {
  key: string
  label: string
  tab: ChapterTab
  reason: string
}

export interface ChapterStateSummary {
  chapterId: number
  stage: ChapterStage
  history: StageHistoryEntry[]
  nextAction: NextAction
  precheck: {
    ok: boolean
    blockers: number
    warnings: number
    items: PrecheckItem[]
  }
}

const PLACEHOLDER_RE = /\[待[^\]]*\]|（暂名）|（待补充）|（待定）|\{占位\}|【待[^】]*】/g

function parseList(raw: unknown): string[] {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw
    return Array.isArray(v) ? v.map(String).map((s) => s.trim()).filter((s) => s.length >= 2) : []
  } catch {
    return []
  }
}

/** 别名/名称冲突：同一名称指向多个实体（角色或世界书条目）时返回冲突描述 */
export function detectAliasConflicts(db: DatabaseSync, novelId: number): Array<{ name: string; targets: string[] }> {
  const map = new Map<string, Set<string>>()
  const add = (name: string, label: string): void => {
    const key = name.trim()
    if (key.length < 2) return
    const set = map.get(key) ?? new Set<string>()
    set.add(label)
    map.set(key, set)
  }
  const chars = db.prepare('SELECT id, name, aliases_json FROM character WHERE novel_id = ?').all(novelId) as Array<{ id: number; name: string; aliases_json: string }>
  for (const c of chars) {
    const label = `角色:${c.name || `#${c.id}`}`
    add(c.name, label)
    for (const a of parseList(c.aliases_json)) add(a, label)
  }
  const entries = db.prepare('SELECT id, name, aliases_json FROM world_entry WHERE novel_id = ?').all(novelId) as Array<{ id: number; name: string; aliases_json: string }>
  for (const e of entries) {
    const label = `设定:${e.name || `#${e.id}`}`
    add(e.name, label)
    for (const a of parseList(e.aliases_json)) add(a, label)
  }
  const out: Array<{ name: string; targets: string[] }> = []
  for (const [name, set] of map) {
    if (set.size >= 2) out.push({ name, targets: [...set] })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 20)
}

export function computePrecheck(db: DatabaseSync, novelId: number, chapterId: number): PrecheckItem[] {
  const ch = db.prepare('SELECT id, title, content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as
    | { id: number; title: string; content: string } | undefined
  if (!ch) throw Object.assign(new Error('章节不存在'), { status: 404 })
  const items: PrecheckItem[] = []
  const content = String(ch.content ?? '')

  // 1) 未裁决阻断项（严格审读）
  const blocking = countUnresolvedBlocking(db, novelId, chapterId)
  if (blocking.count > 0) {
    items.push({
      code: 'UNRESOLVED_BLOCKING', level: 'block',
      message: `有 ${blocking.count} 条未裁决的阻断项（严格审读硬伤），阻断定稿/沉淀`,
      fixHint: '到「检查」页逐条处置（已改/作者保留并填理由/转提案）', tab: 'check'
    })
  }

  // 2) 细纲
  const outline = getChapterOutline(db, novelId, chapterId)
  const hasOutlineText = Object.values(outline.locator).some((v) => String(v).trim()) || outline.units.some((u) => Object.values(u).some((v) => String(v).trim()))
  if (!hasOutlineText) {
    items.push({
      code: 'OUTLINE_MISSING', level: 'warn',
      message: '本章还没有细纲（定位段/单元为空），生成时容易跑偏或水字数',
      fixHint: '到「卷 / 章节规划」点本章「细化」生成细纲，或手工填写', tab: 'materials'
    })
  } else if (outline.state !== 'confirmed') {
    items.push({
      code: 'OUTLINE_UNCONFIRMED', level: 'warn',
      message: '本章细纲尚未确认（草稿状态），写作与材料包以未确认细纲为依据',
      fixHint: '到「卷 / 章节规划」检查并点「确认细纲」', tab: 'materials'
    })
  }

  // 3) 篇幅设定
  const policy = getLengthPolicy(db, novelId)
  if (policy.source === 'default') {
    items.push({
      code: 'LENGTH_UNCONFIGURED', level: 'warn',
      message: `本章篇幅未配置，按默认目标 ${policy.target} 汉字（范围 ${policy.min}–${policy.max}）`,
      fixHint: '到「书核契约 → 阅读体验与情绪承诺 → 章节篇幅」或篇幅设定里配置', tab: 'materials'
    })
  }
  for (const w of policy.warnings ?? []) {
    items.push({ code: 'LENGTH_POLICY_WARN', level: 'warn', message: `篇幅配置异常：${w}`, fixHint: '到「书核契约」修正章节篇幅', tab: 'materials' })
  }

  // 4) 占位符（细纲 + 正文）
  const outlineText = [...Object.values(outline.locator), ...outline.units.flatMap((u) => Object.values(u))].join('\n')
  const outlineHits = outlineText.match(PLACEHOLDER_RE)
  if (outlineHits && outlineHits.length > 0) {
    items.push({
      code: 'PLACEHOLDER_OUTLINE', level: 'warn',
      message: `细纲残留占位符 ${outlineHits.length} 处：${[...new Set(outlineHits)].slice(0, 3).join('、')}`,
      fixHint: '到「卷 / 章节规划」把占位内容补实', tab: 'materials'
    })
  }
  const contentHits = content.match(PLACEHOLDER_RE)
  if (contentHits && contentHits.length > 0) {
    items.push({
      code: 'PLACEHOLDER_CONTENT', level: 'warn',
      message: `正文残留占位符 ${contentHits.length} 处：${[...new Set(contentHits)].slice(0, 3).join('、')}`,
      fixHint: '在正文里补齐占位处，或到「检查」页运行审读定位', tab: 'check'
    })
  }

  // 5) 别名/名称歧义
  const conflicts = detectAliasConflicts(db, novelId)
  if (conflicts.length > 0) {
    // 战役八（D177）：冲突同步进别名候选队列（pending，待作者采纳/忽略，不自动改真源）
    try { syncAliasCandidates(db, novelId, conflicts) } catch { /* 候选队列写入失败不影响预检 */ }
    const first = conflicts[0]
    items.push({
      code: 'ALIAS_CONFLICT', level: 'warn',
      message: `别名/名称歧义 ${conflicts.length} 处，例如「${first.name}」同时指向 ${first.targets.join(' / ')}`,
      fixHint: '到别名候选队列（角色/世界观面板）采纳正确指向或忽略，或手动把重名/别名改成唯一指向', tab: 'materials'
    })
  }

  // 6) 契约留白
  const contracts = listContractParts(db, novelId)
  const blankParts = contracts.parts.filter((p) => p.state === 'blank' || !p.body.trim())
  if (blankParts.length > 0) {
    items.push({
      code: 'CONTRACT_BLANK', level: 'warn',
      message: `作品契约有 ${blankParts.length} 部留白：${blankParts.map((p) => p.label).join('、')}`,
      fixHint: '到「书核契约」填写或由 AI 生成候选（留白合法，但越完整越稳）', tab: 'materials'
    })
  }

  // 7) 基础设定空（仅提示）
  const charCount = (db.prepare('SELECT COUNT(*) AS c FROM character WHERE novel_id = ?').get(novelId) as { c: number }).c
  if (charCount === 0) {
    items.push({ code: 'NO_CHARACTERS', level: 'warn', message: '还没有角色档案，正文容易前后不一致', fixHint: '到「角色」建档或从已写章节提取', tab: 'materials' })
  }

  // 8) 空正文（下一步提示，不算错）
  if (!content.trim()) {
    items.push({ code: 'EMPTY_CONTENT', level: 'info', message: '本章还没有正文', fixHint: '点「生成正文」或直接手写', tab: 'write' })
  }

  return items
}

export function computeChapterState(db: DatabaseSync, novelId: number, chapterId: number): ChapterStateSummary {
  const st = getChapterStage(db, chapterId)
  const items = computePrecheck(db, novelId, chapterId)
  const blockers = items.filter((i) => i.level === 'block')
  const warnings = items.filter((i) => i.level === 'warn')
  const outline = getChapterOutline(db, novelId, chapterId)
  const hasOutline = Object.values(outline.locator).some((v) => String(v).trim()) || outline.units.some((u) => Object.values(u).some((v) => String(v).trim()))
  const content = String((db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as { content?: string } | undefined)?.content ?? '')

  const stage = st.stage
  let nextAction: NextAction
  if (stage === 'settled') {
    nextAction = { key: 'export', label: '本章已沉淀 · 可导出或继续下一章', tab: 'versions', reason: `阶段 ${stage}` }
  } else if (stage === 'polished') {
    nextAction = { key: 'settle', label: '沉淀本章（提取候选并裁决）', tab: 'write', reason: '已润色，下一步沉淀写入设定/角色/事实' }
  } else if (stage === 'reviewed') {
    nextAction = { key: 'polish-or-settle', label: '润色三批或直接沉淀', tab: 'check', reason: '已审读，下一步润色/沉淀' }
  } else if (stage === 'drafted') {
    nextAction = { key: 'review', label: '审读本章（确定性 + 8 维）', tab: 'check', reason: '已有正文，下一步审读' }
  } else {
    // planned / outlined
    if (!hasOutline) nextAction = { key: 'outline', label: '先细化本章细纲', tab: 'materials', reason: '细纲为空，先细化再写' }
    else if (!content.trim()) nextAction = { key: 'generate', label: '生成正文', tab: 'write', reason: '细纲已有，正文为空' }
    else nextAction = { key: 'write', label: '继续写作', tab: 'write', reason: '已有正文，继续写或保存' }
  }
  if (blockers.length > 0) {
    nextAction = { key: 'decide-blocking', label: `先处置 ${blockers.length} 条阻断项`, tab: 'check', reason: blockers[0].message }
  }

  return {
    chapterId,
    stage,
    history: st.history,
    nextAction,
    precheck: { ok: blockers.length === 0 && warnings.length === 0, blockers: blockers.length, warnings: warnings.length, items }
  }
}
