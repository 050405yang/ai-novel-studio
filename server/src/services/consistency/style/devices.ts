/**
 * consistency/style/devices.ts —— 跨章收尾装置（字符 4-gram 跨章文档频率）。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/style/devices.mjs。
 * 抓的是「每章都用同一套动作收尾」，不是词。
 */

const NON_HAN = /[^\u3400-\u4dbf\u4e00-\u9fff]+/g

interface ChapterEntry {
  number: number
  body: string
  spans: Array<{ from: number; to: number; para: number }>
  tailParas: string[]
  pos: Map<string, number[]>
}

export interface Device {
  text: string
  df: number
  chapters: number[]
  grams: number
}

export interface DevicesResult {
  devices: Device[]
  flagged?: number
  note?: string
  thresholds?: { warn: number; flag: number; tail: number; gram: number }
}

export function crossChapterDevices(
  chapters: Array<{ number?: number; text?: string }>,
  options: { tail?: number; gram?: number; deviceWarn?: number; deviceFlag?: number; minChars?: number } = {}
): DevicesResult {
  const list = (Array.isArray(chapters) ? chapters : []).filter((c) => typeof c?.text === 'string' && c.text.trim())
  const tail = options.tail ?? 3
  const gram = options.gram ?? 4
  const warn = options.deviceWarn ?? 3
  const flag = options.deviceFlag ?? 5
  if (list.length < 3) return { devices: [], note: '章节少于 3 章，跨章装置无法统计（同一片段至少要 3 章才能看出复读）' }

  const perChapter: ChapterEntry[] = list.map((c) => {
    const paras = String(c.text).split(/\n\s*\n|\n/).map((p) => p.trim()).filter((p) => p)
    const tailParas = paras.slice(-tail)
    const segBodies = tailParas.map((p) => p.replace(NON_HAN, ''))
    const spans: Array<{ from: number; to: number; para: number }> = []
    let cursor = 0
    for (let i = 0; i < segBodies.length; i++) {
      spans.push({ from: cursor, to: cursor + segBodies[i].length, para: i })
      cursor += segBodies[i].length
    }
    const body = segBodies.join('')
    const pos = new Map<string, number[]>()
    for (let i = 0; i + gram <= body.length; i++) {
      const g = body.slice(i, i + gram)
      const arr = pos.get(g)
      if (arr) arr.push(i)
      else pos.set(g, [i])
    }
    return { number: c.number ?? 0, body, spans, tailParas, pos }
  })

  const seenIn = new Map<string, Set<number>>()
  for (const ch of perChapter) {
    for (const g of ch.pos.keys()) {
      const set = seenIn.get(g)
      if (set) set.add(ch.number)
      else seenIn.set(g, new Set([ch.number]))
    }
  }
  const hot = new Map<string, Set<number>>()
  for (const [g, set] of seenIn) if (set.size >= warn) hot.set(g, set)
  if (!hot.size) {
    return { devices: [], flagged: 0, note: `没有片段在 ≥${warn} 章里同时出现（收尾装置不重复）`, thresholds: { warn, flag, tail, gram } }
  }

  const parent = new Map<string, string>([...hot.keys()].map((g) => [g, g]))
  const find = (x: string): string => {
    let r = x
    while (parent.get(r) !== r) r = parent.get(r)!
    while (parent.get(x) !== r) { const nx = parent.get(x)!; parent.set(x, r); x = nx }
    return r
  }
  const union = (a: string, b: string): void => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(rb, ra)
  }
  const paraAt = (ch: ChapterEntry, idx: number): number => {
    for (const s of ch.spans) if (idx >= s.from && idx < s.to) return s.para
    return -1
  }
  for (const ch of perChapter) {
    const marks: Array<{ g: string; i: number }> = []
    for (const [g, arr] of ch.pos) if (hot.has(g)) for (const i of arr) marks.push({ g, i })
    marks.sort((a, b) => a.i - b.i)
    for (let k = 1; k < marks.length; k++) {
      if (marks[k].i - marks[k - 1].i > gram) continue
      if (paraAt(ch, marks[k].i) !== paraAt(ch, marks[k - 1].i)) continue
      union(marks[k].g, marks[k - 1].g)
    }
  }

  const groups = new Map<string, { grams: Set<string>; chapters: Set<number> }>()
  for (const [g, set] of hot) {
    const root = find(g)
    let grp = groups.get(root)
    if (!grp) { grp = { grams: new Set(), chapters: new Set(set) }; groups.set(root, grp) }
    grp.grams.add(g)
    for (const n of [...grp.chapters]) if (!set.has(n)) grp.chapters.delete(n)
  }

  const devices: Device[] = []
  for (const grp of groups.values()) {
    if (grp.chapters.size < warn) continue
    const nums = [...grp.chapters].sort((a, b) => a - b)
    const ch = perChapter.find((c) => c.number === nums[0])
    if (!ch) continue
    const paraHits = new Map<number, number>()
    for (const g of grp.grams) {
      for (const i of ch.pos.get(g) ?? []) {
        const p = paraAt(ch, i)
        paraHits.set(p, (paraHits.get(p) ?? 0) + 1)
      }
    }
    let bestPara = -1
    let bestN = 0
    for (const [p, n] of paraHits) if (n > bestN) { bestN = n; bestPara = p }
    let lo = Infinity
    let hi = -1
    for (const g of grp.grams) {
      for (const i of ch.pos.get(g) ?? []) {
        if (paraAt(ch, i) !== bestPara) continue
        if (i < lo) lo = i
        if (i + gram > hi) hi = i + gram
      }
    }
    if (hi <= lo) continue
    if (hi - lo < (options.minChars ?? 6)) continue
    let text = originalSlice(ch, lo, hi)
    const stop = /[。！？!?…；;]/.exec(text)
    if (stop) text = text.slice(0, stop.index + 1)
    devices.push({ text, df: grp.chapters.size, chapters: nums, grams: grp.grams.size })
  }
  devices.sort((a, b) => b.df - a.df || b.text.length - a.text.length)

  return {
    devices,
    flagged: devices.filter((d) => d.df >= flag).length,
    note: devices.length ? '' : `没有片段在 ≥${warn} 章里同时出现（收尾装置不重复）`,
    thresholds: { warn, flag, tail, gram },
  }
}

function originalSlice(ch: ChapterEntry, lo: number, hi: number): string {
  const span = ch.spans.find((s) => lo >= s.from && lo < s.to)
  if (!span) return ch.body.slice(lo, hi)
  const paraText = ch.tailParas[span.para]
  const k0 = lo - span.from
  const k1 = Math.min(hi, span.to) - span.from
  let seen = 0
  let from = -1
  let to = paraText.length
  for (let i = 0; i < paraText.length; i++) {
    const code = paraText.charCodeAt(i)
    const isHan = (code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)
    if (!isHan) continue
    if (seen === k0 && from < 0) from = i
    if (seen === k1 - 1) {
      let j = i + 1
      while (j < paraText.length && /[、，,：:]/.test(paraText[j])) j += 1
      to = (j < paraText.length && /[。！？!?…；;]/.test(paraText[j])) ? j + 1 : i + 1
      break
    }
    seen += 1
  }
  return from < 0 ? ch.body.slice(lo, hi) : paraText.slice(from, to)
}
