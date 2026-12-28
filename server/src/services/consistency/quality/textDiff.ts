/**
 * 来源：dsh-novel-suite v0.9.0（MIT，quality/text-diff.mjs）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/quality/textDiff.ts —— 句/行级精确对比（Myers diff，零依赖纯函数）。
 *
 * 适配：中文句切（。？！保留标点）与行切；hunk 输出 {before, after} 成对文本（审校关心「原来是什么、现在是什么」）。
 * 超限（编辑距离 > maxEditLength）返回 undefined 不抛错（宁可不比完，也不卡死宿主）。
 */

const MAX_EDIT_LENGTH_DEFAULT = 4000

/** 中文句切：句末标点（。？！连同引号/括号收尾）为界，保留标点；尾段无标点也算一句。 */
export function tokenizeSentences(text: unknown): string[] {
  const s = String(text ?? '')
  return s.match(/[^。？！.?!]*[。？！.?!]+[”"」』）)]*|\S+$/gs) ?? []
}

/** 行切：保留换行符在行尾。 */
export function tokenizeLines(text: unknown): string[] {
  return String(text ?? '').match(/.*?\n|.+$/gs) ?? []
}

export interface DiffChange {
  added: boolean
  removed: boolean
  count: number
  value: string
}

interface PathNode {
  count: number
  added: boolean
  removed: boolean
  prev: PathNode | undefined
}

interface Path {
  oldPos: number
  last: PathNode | undefined
}

function buildValues(last: PathNode | undefined, newTokens: string[], oldTokens: string[]): DiffChange[] {
  const components: Array<PathNode & { value?: string; prev?: PathNode }> = []
  let node = last
  while (node) {
    components.push(node)
    node = node.prev
  }
  components.reverse()
  let newPos = 0
  let oldPos = 0
  const out: DiffChange[] = []
  for (const c of components) {
    let value: string
    if (c.removed) {
      value = oldTokens.slice(oldPos, oldPos + c.count).join('')
      oldPos += c.count
    } else {
      value = newTokens.slice(newPos, newPos + c.count).join('')
      newPos += c.count
      if (!c.added) oldPos += c.count
    }
    out.push({ added: c.added, removed: c.removed, count: c.count, value })
  }
  return out
}

/** Myers diff 核心；超级限返回 undefined。 */
export function diffTokens(
  oldTokens: string[],
  newTokens: string[],
  { maxEditLength = MAX_EDIT_LENGTH_DEFAULT }: { maxEditLength?: number } = {}
): DiffChange[] | undefined {
  const oldLen = oldTokens.length
  const newLen = newTokens.length
  let maxD = oldLen + newLen
  if (Number.isFinite(maxEditLength)) maxD = Math.min(maxD, maxEditLength)

  const addToPath = (path: Path, added: boolean, removed: boolean, oldPosInc: number): Path => {
    const last = path.last
    if (last && last.added === added && last.removed === removed) {
      return { oldPos: path.oldPos + oldPosInc, last: { count: last.count + 1, added, removed, prev: last.prev } }
    }
    return { oldPos: path.oldPos + oldPosInc, last: { count: 1, added, removed, prev: last } }
  }

  const extractCommon = (basePath: Path, k: number): number => {
    let oldPos = basePath.oldPos
    let newPos = oldPos - k
    let common = 0
    while (newPos + 1 < newLen && oldPos + 1 < oldLen && oldTokens[oldPos + 1] === newTokens[newPos + 1]) {
      newPos++
      oldPos++
      common++
    }
    if (common) basePath.last = { count: common, added: false, removed: false, prev: basePath.last }
    basePath.oldPos = oldPos
    return newPos
  }

  const initial: Path = { oldPos: -1, last: undefined }
  let newPos = extractCommon(initial, 0)
  if (initial.oldPos + 1 >= oldLen && newPos + 1 >= newLen) return buildValues(initial.last, newTokens, oldTokens)

  const offset = newLen + 1
  const bestPath: Array<Path | undefined> = new Array(oldLen + newLen + 3)
  bestPath[offset] = initial

  let minDiag = -Infinity
  let maxDiag = Infinity
  if (initial.oldPos + 1 >= oldLen) maxDiag = -1
  if (newPos + 1 >= newLen) minDiag = 1

  let editLength = 1
  while (editLength <= maxD) {
    let found: Path | null = null
    for (let k = Math.max(minDiag, -editLength); k <= Math.min(maxDiag, editLength); k += 2) {
      const removePath = bestPath[offset + k - 1]
      const addPath = bestPath[offset + k + 1]
      if (removePath) bestPath[offset + k - 1] = undefined

      const canAdd = !!(addPath && addPath.oldPos - k < newLen)
      const canRemove = !!(removePath && removePath.oldPos + 1 < oldLen)
      if (!canAdd && !canRemove) {
        bestPath[offset + k] = undefined
        continue
      }

      let basePath: Path
      if (!canRemove || (canAdd && removePath!.oldPos < addPath!.oldPos)) {
        basePath = addToPath(addPath!, true, false, 0)
      } else {
        basePath = addToPath(removePath!, false, true, 1)
      }

      newPos = extractCommon(basePath, k)
      if (basePath.oldPos + 1 >= oldLen && newPos + 1 >= newLen) {
        found = basePath
        break
      }
      bestPath[offset + k] = basePath
      if (basePath.oldPos + 1 >= oldLen) maxDiag = Math.min(maxDiag, k - 1)
      if (newPos + 1 >= newLen) minDiag = Math.max(minDiag, k + 1)
    }
    if (found) return buildValues(found.last, newTokens, oldTokens)
    editLength++
  }
  return undefined
}

export function diffSentences(before: unknown, after: unknown, options?: { maxEditLength?: number }): DiffChange[] | undefined {
  return diffTokens(tokenizeSentences(before), tokenizeSentences(after), options)
}

export function diffLines(before: unknown, after: unknown, options?: { maxEditLength?: number }): DiffChange[] | undefined {
  return diffTokens(tokenizeLines(before), tokenizeLines(after), options)
}

export function summarizeChanges(changes: DiffChange[] | undefined): Record<string, unknown> {
  if (!changes) return { computable: false, changedSentences: 0, addedSentences: 0, removedSentences: 0 }
  let added = 0
  let removed = 0
  for (const c of changes) {
    if (c.added) added += c.count
    if (c.removed) removed += c.count
  }
  return {
    computable: true,
    changedSentences: added + removed,
    addedSentences: added,
    removedSentences: removed,
    formula: 'changed = added + removed（句级 change 计数）'
  }
}

export interface DiffHunk {
  oldStart: number
  newStart: number
  before: string
  after: string
  added: number
  removed: number
}

function collectContext(changes: DiffChange[], index: number, dir: number, context: number): { text: string; count: number } {
  let text = ''
  let count = 0
  let i = index
  while (i >= 0 && i < changes.length && count < context) {
    const c = changes[i]
    if (c.added || c.removed) break
    text = dir > 0 ? text + c.value : c.value + text
    count += c.count
    i += dir
  }
  return { text, count }
}

/** 把 change 数组聚合成带上下文的 hunks：相邻改动合并，前后各带 context 个未改动句。 */
export function buildHunks(changes: DiffChange[] | undefined, { context = 1, limit = 12 }: { context?: number; limit?: number } = {}): DiffHunk[] {
  if (!changes) return []
  const hunks: DiffHunk[] = []
  let current: DiffHunk | null = null
  const marks: Array<{ oldStart: number; newStart: number }> = []
  let o = 1
  let n = 1
  for (const c of changes) {
    marks.push({ oldStart: o, newStart: n })
    if (c.added) n += c.count
    else if (c.removed) o += c.count
    else { o += c.count; n += c.count }
  }
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i]
    if (!c.added && !c.removed) continue
    if (!current) {
      const ctxBefore = collectContext(changes, i - 1, -1, context)
      current = {
        oldStart: marks[i].oldStart - ctxBefore.count,
        newStart: marks[i].newStart - ctxBefore.count,
        before: ctxBefore.text,
        after: ctxBefore.text,
        added: 0,
        removed: 0
      }
    }
    if (c.added) {
      current.after += c.value
      current.added += c.count
    } else {
      current.before += c.value
      current.removed += c.count
    }
    const next = changes[i + 1]
    const isNextChange = next && (next.added || next.removed)
    if (!isNextChange) {
      const ctxAfter = collectContext(changes, i + 1, 1, context)
      current.before += ctxAfter.text
      current.after += ctxAfter.text
      if (current.added || current.removed) hunks.push(current)
      current = null
    }
  }
  if (current && (current.added || current.removed)) hunks.push(current)
  return hunks.slice(0, Math.max(0, limit))
}
