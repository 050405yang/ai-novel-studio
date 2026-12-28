/**
 * consistency/lore/diff.ts —— 编辑距离 ≤1 的候选对索引。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/lore/diff.mjs。
 * 只负责筛候选，命中后仍需用 editDistanceAtMost1 精确复核。
 */

/** 一个词的缺一字符键集合。 */
function diffKeys(s: string): string[] {
  const keys = [`A|${s.length}|${s}`]
  for (let i = 0; i < s.length; i++) {
    const del = s.slice(0, i) + s.slice(i + 1)
    keys.push(`A|${del.length}|${del}`, `P|${del.length}|${i}|${del}`)
  }
  return keys
}

/**
 * 同一首字桶内，找出每个词所有「编辑距离可能为 1」的后续词下标。
 * @param terms 同桶内的词（保序）
 * @returns 与 terms 等长；out[i] 是 j>i 的候选下标，升序、无重复
 */
export function edit1Pairs(terms: string[]): number[][] {
  const n = terms.length
  const out: number[][] = Array.from({ length: n }, () => [])
  if (n < 2) return out
  const keysOf = terms.map(diffKeys)
  const index = new Map<string, number[]>()
  for (let i = 0; i < n; i++) {
    for (const k of keysOf[i]) {
      let ids = index.get(k)
      if (!ids) { ids = []; index.set(k, ids) }
      ids.push(i)
    }
  }
  const marks = new Int32Array(n)
  let stamp = 0
  for (let i = 0; i < n; i++) {
    stamp += 1
    const js: number[] = []
    for (const k of keysOf[i]) {
      for (const j of index.get(k) ?? []) {
        if (j > i && marks[j] !== stamp) { marks[j] = stamp; js.push(j) }
      }
    }
    js.sort((x, y) => x - y)
    out[i] = js
  }
  return out
}
