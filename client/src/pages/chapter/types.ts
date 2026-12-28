// v0.25.0（审查 S1）：ChapterExecutionPage 拆分出的共享类型与工具。
// 此前这些类型内联在 1989 行的页面文件里，抽出的子组件无法独立引用。

/** 中文字符计数（字数分离口径：与服务端 word_count 一致） */
export function countCjk(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) ?? []).length
}

/** CodeMirror ChangeSet 的最小结构（只用于统计插入文本字数） */
export interface InsertChangesLike {
  iterChanges(f: (fromA: number, toA: number, fromB: number, toB: number, inserted: { toString(): string }) => void): void
}

/** D166：从 ChangeSet 逐条插入文本统计新增中文字数（禁止读取内部 inserted 数组字段） */
export function countInsertedCjk(changes: InsertChangesLike): number {
  let total = 0
  changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
    total += countCjk(inserted.toString())
  })
  return total
}

export interface PendingData {
  pendingFacts: Array<{ id: number; content: string }>
  pendingCharacters: Array<{ id: number; name: string; profile: Record<string, string> }>
}

export interface ProofreadIssue {
  type: string
  location: string
  problem: string
  suggestion: string
}

export interface CtxSection {
  key: string
  label: string
  chars: number
  tokens: number
  source?: string
  version?: string
  completeness?: 'full' | 'partial' | 'empty'
}

export interface ChapterVersion {
  id: number
  note: string
  createdAt: string
  wordCount: number
  preview: string
  role?: 'snapshot' | 'candidate' | 'selected'
  pinned?: boolean
}

// v1.0 后续（A1 多候选分支生成）：一份候选构想（各为一条 chapter_version 快照）
export interface CandidateDraft {
  index: number
  note: string
  content: string
  wordCount: number
  versionId: number
}

export interface ResourceDetail {
  title: string
  body: string
}

export interface MemoryData {
  characters: Array<{ name: string; states: string[] }>
  factions: Array<{ name: string; currentState: string }>
  pendingFacts: Array<{ id: number; content: string }>
}

export type ResourceTabKey = 'chapters' | 'characters' | 'world' | 'rules'
