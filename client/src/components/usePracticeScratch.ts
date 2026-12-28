import { useState } from 'react'

/** CP-1227 小练笔：只在当前页面内存里的两栏草稿。
 *  不读正文、不替换正文、不联网、不调用模型、不写 localStorage/sessionStorage/IndexedDB/cookie。
 *  清空时机：① 点「清空」并确认；② 换书（novelId 变化，下一次渲染立即置空且不保留旧书内容）；
 *  ③ 离开当前页面或刷新（组件/hook 卸载）。收起卡片、换题不清空。 */

export interface ScratchDraft { before: string; after: string }
const EMPTY_SCRATCH: ScratchDraft = { before: '', after: '' }

export interface ScratchStats { beforeChars: number; afterChars: number; delta: number; changed: boolean }

export function scratchStats(draft: ScratchDraft): ScratchStats {
  const beforeChars = Array.from(draft.before).length
  const afterChars = Array.from(draft.after).length
  return { beforeChars, afterChars, delta: afterChars - beforeChars, changed: draft.after.trim() !== draft.before.trim() }
}

export interface PracticeScratchControl {
  draft: ScratchDraft
  update: (patch: Partial<ScratchDraft>) => void
  replace: (next: ScratchDraft) => void
  clear: () => void
}

/** 由父组件（WritingPracticeCard）持有，收起/展开内层卡片时草稿不随子组件卸载而丢；换书立即失效。 */
export function usePracticeScratch(novelId: number): PracticeScratchControl {
  const [state, setState] = useState<{ owner: number; draft: ScratchDraft }>({ owner: novelId, draft: EMPTY_SCRATCH })
  // 换书：不仅这一次渲染用空草稿，还要把旧书草稿立刻丢掉（否则切回旧书会复活）。
  if (state.owner !== novelId) setState({ owner: novelId, draft: EMPTY_SCRATCH })
  const current = state.owner === novelId ? state.draft : EMPTY_SCRATCH
  return {
    draft: current,
    update: (patch) => setState((prev) => ({
      owner: novelId,
      draft: { ...(prev.owner === novelId ? prev.draft : EMPTY_SCRATCH), ...patch }
    })),
    replace: (next) => setState({ owner: novelId, draft: { before: next.before, after: next.after } }),
    clear: () => setState({ owner: novelId, draft: EMPTY_SCRATCH })
  }
}
