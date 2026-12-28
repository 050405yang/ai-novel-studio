/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * story/simulation.ts —— 多角色场景推演输入装配（纯函数，只装配输入、不生成正文）。
 *
 * 与写前上下文的分工：那个给一次场景上下文；这个给逐角色视角包
 * （亲历事件 / 知道 / 不知道 / 目标 / 冲突），供逐角色独立推演；
 * 「不知道」显式隔离（防泄底）。
 */
import { normalizeEventDrafts, type NormalizedEvent } from './events'
import { text, list, strings } from './shared'

export interface PerspectivePack {
  id: string
  name: string
  summary: string
  experiences: string[]
  goals: string[]
  conflicts: string[]
  relatedEvents: Array<{ id: string; title: string; status: string }>
  knows: string[]
  unknown: string[]
  directive: string
}

export interface PerspectiveKnowledge {
  knows?: unknown
  unknown?: unknown
}

export function buildPerspectivePack(input: {
  character?: Record<string, unknown>
  events?: unknown
  knowledge?: PerspectiveKnowledge
} = {}): PerspectivePack {
  const character = input.character ?? {}
  const events = input.events ?? []
  const knowledge = input.knowledge ?? {}
  const id = text(character.id, 100)
  const name = text(character.name, 100) || id || '未命名'
  const related = normalizeEventDrafts(events).filter((e) => e.characters.includes(id))
  return {
    id,
    name,
    summary: text(character.summary ?? character.cardSummary, 500),
    experiences: strings(character.experiences ?? character.history).slice(0, 8),
    goals: strings(character.goals).slice(0, 8),
    conflicts: strings(character.conflicts).slice(0, 8),
    relatedEvents: related.map((e) => ({ id: e.id, title: e.title, status: e.status })),
    knows: strings(knowledge.knows, 200).slice(0, 20),
    unknown: strings(knowledge.unknown, 200).slice(0, 20),
    directive: `以「${name}」的视角独立决策：在此场景中 ta 会做什么、说什么？只输出该角色的行动与台词要点；不要替其他角色决定，不要使用 ta 不知道的信息。`,
  }
}

export function buildSceneSimulation(input: {
  characters?: unknown
  characterIds?: unknown
  events?: unknown
  goal?: unknown
  conflict?: unknown
  setting?: unknown
  perspective?: Record<string, PerspectiveKnowledge>
} = {}): {
  scene: { goal: string; conflict: string; setting: string }
  cast: PerspectivePack[]
  instruction: string
  warnings: string[]
} {
  const selected = new Set(strings(input.characterIds))
  const cast = list<Record<string, unknown>>(input.characters)
    .filter((c) => c && typeof c === 'object' && (!selected.size || selected.has(c.id as string)))
    .map((c) => buildPerspectivePack({ character: c, events: input.events, knowledge: input.perspective?.[c.id as string] ?? {} }))
  const warnings: string[] = []
  if (cast.length && !cast.some((m) => m.knows.length || m.unknown.length)) {
    warnings.push('没有任何角色标注知道/不知道：推演时请人工控制信息边界，防止角色引用不该知道的信息。')
  }
  for (const member of cast) if (!member.goals.length) warnings.push(`${member.name} 没有目标字段，视角包不完整。`)
  return {
    scene: { goal: text(input.goal, 1000), conflict: text(input.conflict, 1000), setting: text(input.setting, 1000) },
    cast,
    instruction: '逐角色独立推演，再汇总为场景事件序列与候选稿草稿；候选稿须经用户确认后走方案或写章门禁。本模块只装配输入，不生成或写入正文。',
    warnings,
  }
}

export type { NormalizedEvent }
