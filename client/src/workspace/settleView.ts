import type { QueryClient } from '@tanstack/react-query'
import type { SettleChapterData, SettleCandidateData, SettleRunData } from '../api'

export const AI_KINDS = ['chapter_summary', 'foreshadow', 'timeline_event', 'world_fact', 'character_update', 'character_relation', 'memory_entry'] as const
const labels: Record<string, string> = {
  chapter_summary: '章节摘要', foreshadow: '伏笔', timeline_event: '时间线事件', world_fact: '世界事实',
  character_update: '角色更新', character_relation: '角色关系', memory_entry: '长期记忆',
  world_entry_new: '新设定条目', character_new: '新角色', state_delta: '状态变化'
}
export const STATUS = { pending: '待处理', adopted: '已采纳', rejected: '已忽略', merged: '已合并' }
export const STATUS_OPTIONS = Object.keys(STATUS) as SettleCandidateData['status'][]

export function kindLabel(kind: string): string {
  return Object.hasOwn(labels, kind) ? labels[kind] : '其他资料'
}

export function chapterLabel(c?: SettleChapterData): string {
  return c ? ['第' + c.seq + '章', c.title].filter(Boolean).join(' · ') : '原章节已移除或没有正文'
}

export function running(run?: SettleRunData): boolean {
  return run?.status === 'running' || run?.status === 'queued'
}

const fieldLabels: Record<string, string> = {
  characters: '角色', relationships: '人物关系', foreshadowing: '伏笔', timeline: '时间线',
  worldRules: '世界规则', countdowns: '倒计时', name: '名称', type: '类型', description: '说明',
  note: '备注', relation: '关系', fromName: '发起人', toName: '对象', op: '动作', content: '内容',
  title: '标题', timeRef: '时间', fact: '事实', location: '地点', mentalState: '心理状态',
  totalUnits: '总时长', elapsedUnits: '已过时长', summary: '摘要', text: '记录', background: '背景',
  goal: '目标', weakness: '弱点', personality: '性格', roleType: '角色定位'
}

// 只展示服务端实际计划中可读的字段。状态变化可嵌套多组记录，不能直接拼接对象。
export function changeText(value: unknown, depth = 0): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (!value || typeof value !== 'object' || depth >= 5) return ''
  if (Array.isArray(value)) return value.map(v => changeText(v, depth + 1)).filter(Boolean).join('\n')
  return Object.entries(value).flatMap(([key, v]) => {
    if (!Object.hasOwn(fieldLabels, key)) return []
    const text = key === 'op' && v === 'planted' ? '埋下' : changeText(v, depth + 1)
    if (!text) return []
    return [fieldLabels[key] + (Array.isArray(v) ? '\n' : ' · ') + text]
  }).join('\n')
}

const byKind: Record<string, string[]> = {
  world_fact: ['worldbook', 'worldbook-facts'],
  world_entry_new: ['worldbook', 'worldbook-facts', 'novel'],
  character_update: ['characters', 'novel', 'brief'],
  character_new: ['characters', 'novel'],
  character_relation: ['relations'],
  foreshadow: ['novel-foreshadows', 'novel-stats', 'foreshadow-cross'],
  chapter_summary: ['chapters', 'novel', 'publish-kit'],
  memory_entry: [], // MemoryPanel 手动读取，与沉淀页分开挂载。
  timeline_event: ['timeline'],
  state_delta: []
}

export async function invalidateSettle(qc: QueryClient, novelId: number, kinds: string[] = []): Promise<void> {
  const keys = new Set(['settle-candidates', 'settle-runs'])
  if (kinds.length) {
    for (const key of ['prewrite', 'materials', 'context-preview', 'light-check', 'next-action', 'state-projection']) keys.add(key)
    for (const kind of kinds) {
      if (Object.hasOwn(byKind, kind)) for (const key of byKind[kind]) keys.add(key)
    }
  }
  const updates = Array.from(keys, key => qc.invalidateQueries({ queryKey: [key, novelId] }))
  if (kinds.includes('character_new')) updates.push(qc.invalidateQueries({ queryKey: ['novels'] }))
  await Promise.all(updates)
}
