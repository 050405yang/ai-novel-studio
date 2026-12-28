import { FileText, ShieldCheck, Globe, Users, BookMarked, Search, Feather, Bot, Activity, PenTool, Network } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

export type Tab = 'design' | 'setup' | 'constraints' | 'world' | 'characters' | 'volumes' | 'analysis' | 'style' | 'agents' | 'health' | 'relations' | 'craft'

export interface StepDef {
  key: Tab
  label: string
  desc: string
  icon: LucideIcon
}

// D161：「本书创作流程」只保留主线步骤（9 步），AI 团队与拆书移入工具/参考区不计步数
export const STEPS: StepDef[] = [
  { key: 'design', label: '书核契约', desc: '作品契约六部（可手编/留白）+ 篇幅设定', icon: FileText },
  { key: 'setup', label: '项目设定', desc: '书名 / 流派 / 书级 framing', icon: FileText },
  { key: 'constraints', label: '创作约束', desc: '硬性要求 / 偏好（全链注入+校验）', icon: ShieldCheck },
  { key: 'world', label: '世界观', desc: '世界手册 / 势力 / 地图', icon: Globe },
  { key: 'characters', label: '角色', desc: '名册 / 待确认 / 资源账本', icon: Users },
  { key: 'volumes', label: '卷 / 章节规划', desc: '卷战略 / 节奏板 / 章节清单', icon: BookMarked },
  { key: 'style', label: '写法引擎', desc: '特征提取 / 风格注入 / 反 AI', icon: Feather },
  { key: 'health', label: '体检', desc: '时间线/设定/关系/伏笔/对白/结构/文风', icon: Activity },
  { key: 'craft', label: '创作辅助', desc: '场景推演 / 事件规划', icon: PenTool },
  { key: 'relations', label: '关系图', desc: '人物关系图谱 / 关系链 / 剧透进度', icon: Network }
]

export const TOOL_TABS: StepDef[] = [
  { key: 'analysis', label: '拆书', desc: '题材定位 / 剧情结构 / 人物系统', icon: Search },
  { key: 'agents', label: 'AI 团队', desc: '部门智能体 / 对话即创作', icon: Bot }
]

export const STEP_GROUPS: Array<{ title: string; keys: Tab[] }> = [
  { title: '写前', keys: ['design', 'setup', 'constraints', 'world', 'characters'] },
  { title: '规划', keys: ['volumes', 'style'] },
  { title: '质量', keys: ['health', 'craft', 'relations'] }
]

export function groupOfTab(tab: Tab): string {
  return STEP_GROUPS.find((g) => g.keys.includes(tab))?.title ?? STEP_GROUPS[0].title
}

export function isFlowTab(tab: string): tab is Tab {
  return STEPS.some((s) => s.key === tab)
}

export function isKnownTab(tab: string): tab is Tab {
  return isFlowTab(tab) || TOOL_TABS.some((s) => s.key === tab)
}
