export interface StepView {
  agentId: number
  role: string
  stage: string
  maxTokens?: number
  include?: string[]
  if?: unknown
  production?: { output: string; reviewRounds?: number }
}

export interface SolutionView {
  id: number
  name: string
  description: string
  primaryAgentId: number | null
  steps: StepView[]
  version: number
  enabled: number
}

export interface SkillView {
  id: number | string
  name: string
  description?: string
  bodyMd?: string
}

export interface AgentOption {
  id: number
  name: string
  role: string
  description?: string
}

export interface RunTarget {
  novelId: number
  chapterId: number
}

export interface RunResult {
  run: Record<string, unknown>
  summary: string
}

export const STAGE_LABEL: Record<string, string> = {
  post_generate: '正文后',
  review: '审核',
  whole_book: '整本'
}

export const STAGE_ORDER: Array<{ key: string; label: string; desc: string }> = [
  { key: 'post_generate', label: '正文后增强', desc: '在正文生成后跑（复核/补写/检查）' },
  { key: 'review', label: '审核增强', desc: '审核类步骤（问题清单/一致性核对）' },
  { key: 'whole_book', label: '整本模式（预留）', desc: '整本流水线（执行器未实现）' }
]
