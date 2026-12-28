// 参考能力核验补齐（D172）：润色保真核对（clean-room 自写）
// 润色只应做「可预期规范化」：不得丢失人物/地名/术语名、引号内专名、书名号、数字与拉丁词。
// 对比润色前后，产出 ok/missingNames/missingQuotes/changedNumbers，让作者在 diff 预览里一眼看到保真风险。
export interface FidelityReport {
  ok: boolean
  checkedNames: number
  missingNames: string[]
  missingQuotes: string[]
  changedNumbers: Array<{ before: string; after: string }>
}

function countOf(text: string, needle: string): number {
  if (!needle) return 0
  let n = 0
  let idx = 0
  for (;;) {
    const i = text.indexOf(needle, idx)
    if (i < 0) break
    n += 1
    idx = i + needle.length
  }
  return n
}

function extractQuoted(text: string): string[] {
  const out: string[] = []
  const re = /「([^」]{1,40})」|『([^』]{1,40})』|“([^”]{1,40})”|"([^"]{1,40})"|《([^》]{1,40})》/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const s = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? ''
    if (s.trim()) out.push(s)
  }
  return out
}

function digits(text: string): string[] {
  return text.match(/\d+(?:\.\d+)?/g) ?? []
}

export function checkFidelity(before: string, after: string, protectedNames: Array<{ name: string; aliases?: string[] }> = []): FidelityReport {
  const missingNames: string[] = []
  let checked = 0
  const seen = new Set<string>()
  for (const ent of protectedNames) {
    for (const raw of [ent.name, ...(ent.aliases ?? [])]) {
      const name = String(raw ?? '').trim()
      if (name.length < 2 || seen.has(name)) continue
      seen.add(name)
      checked += 1
      const b = countOf(before, name)
      if (b === 0) continue
      const a = countOf(after, name)
      if (a < b) missingNames.push(name)
    }
  }

  const missingQuotes: string[] = []
  const qBefore = extractQuoted(before)
  const qAfter = extractQuoted(after)
  const afterCount = new Map<string, number>()
  for (const q of qAfter) afterCount.set(q, (afterCount.get(q) ?? 0) + 1)
  for (const q of qBefore) {
    const left = afterCount.get(q) ?? 0
    if (left <= 0) missingQuotes.push(q)
    else afterCount.set(q, left - 1)
  }

  const dBefore = digits(before)
  const dAfter = digits(after)
  const afterDigits = new Map<string, number>()
  for (const d of dAfter) afterDigits.set(d, (afterDigits.get(d) ?? 0) + 1)
  const changedNumbers: Array<{ before: string; after: string }> = []
  for (const d of dBefore) {
    const left = afterDigits.get(d) ?? 0
    if (left <= 0) changedNumbers.push({ before: d, after: '（已改/缺失）' })
    else afterDigits.set(d, left - 1)
  }
  for (const [d, left] of afterDigits) {
    for (let i = 0; i < left; i++) changedNumbers.push({ before: '（无）', after: d })
  }

  return {
    ok: missingNames.length === 0 && missingQuotes.length === 0 && changedNumbers.length === 0,
    checkedNames: checked,
    missingNames: [...new Set(missingNames)].slice(0, 20),
    missingQuotes: [...new Set(missingQuotes)].slice(0, 20),
    changedNumbers: changedNumbers.slice(0, 20)
  }
}
