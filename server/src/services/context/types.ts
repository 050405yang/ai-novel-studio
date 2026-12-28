// 上下文域共享类型（重构计划 R6.1 / spec §3.5）
import type { LlmMessage } from '../llm/types'

export interface CharacterLedgerEntry {
  id: number
  name: string
  status: string
  profile: string
}

export interface FrozenContext {
  writingRules?: string
  contract: string
  world: string
  characters: string
  external?: string // P4 外部资料直塞
  guidance?: string // P19 ①：书级创作引导
  hash: string
}

export interface ChapterWriteContext {
  messages: LlmMessage[]
  frozenHash: string
  budgetUsed: number
  budgetLimit: number
  /** 上下文段清单（来源/版本/完整性/chars/tokens；供 context-preview 与作者自查） */
  segments: ContextSegment[]
  /** 战役八（D177）：同层参考段可解释排序（basis + 每段 score/parts） */
  ranking?: { basis: string[]; segments: Array<{ key: string; score: number; parts: Record<string, number> }> }
}

export interface ContextSegment {
  key: string
  label: string
  chars: number
  tokens: number
  source: string
  version: string
  completeness: 'full' | 'partial' | 'empty'
  /** 同层排序得分（仅参与排序的参考段有值） */
  rank?: { score: number; parts: Record<string, number> }
}

export type { LlmMessage }
