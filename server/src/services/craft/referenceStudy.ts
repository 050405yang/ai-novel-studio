/**
 * craft/referenceStudy.ts —— 参考小说证据化分析（P1，确定性、零模型）。
 *
 * 借鉴 webnovel-writer 的 reference analysis：每条结论必须带章节与原句证据，
 * 不做「全书通篇点评」。切章只看「第N章 / # 标题」或分隔行，缺标题则按 ~3000 字切段并注明。
 */
import { splitParagraphs } from './text'

export interface ReferenceEvidenceQuote {
  chapter: number
  quote: string
  reason: string
}

export interface ReferenceChapterTakeaway {
  chapter: number
  title: string
  chars: number
  openingQuote: string
  endingQuote: string
  tension: number
  dialogueRatio: number
}

export interface ReferenceStudyResult {
  ok: boolean
  chapters: ReferenceChapterTakeaway[]
  evidence: ReferenceEvidenceQuote[]
  notes: string[]
  report: string
}

function countHan(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) ?? []).length
}

function dialogueRatio(text: string): number {
  const overall = text.length
  if (!overall) return 0
  // 按原先的非重叠规则计数，未闭合的引号不计入对话。
  let quoted = 0
  let start = -1
  for (let i = 0; i < overall; i += 1) {
    const ch = text[i]
    if (start < 0) {
      if (ch === '“' || ch === '"' || ch === '「') start = i + 1
    } else if (ch === '”' || ch === '"' || ch === '」') {
      quoted += i - start
      start = -1
    }
  }
  return quoted / overall
}

function tension(text: string): number {
  const han = Math.max(1, countHan(text))
  const conflict = (text.match(/不|别|凭什么|滚|杀|打|抢|威胁|逼|骂|冷笑|刀|血|死|恨|怒|吼|拒绝|砸/g) ?? []).length
  const short = (text.split(/[。！？!?\n]+/).filter((s) => s.trim().length > 0 && s.trim().length <= 12).length)
  const sentences = Math.max(1, text.split(/[。！？!?\n]+/).filter((s) => s.trim()).length)
  const c = Math.min(1, (conflict * 1000) / han / 20)
  const s = Math.min(1, short / sentences / 0.5)
  const d = Math.min(1, dialogueRatio(text) / 0.4)
  return Number((0.4 * d + 0.35 * c + 0.25 * s).toFixed(2))
}

export function splitReferenceChapters(text: string): Array<{ title: string; body: string }> {
  const src = String(text ?? '')
  const lines = src.split(/\r?\n/)
  const chapters: Array<{ title: string; body: string }> = []
  let title = ''
  let buf: string[] = []
  const flush = (): void => {
    const body = buf.join('\n').trim()
    if (body) chapters.push({ title: title || '', body })
    buf = []
  }
  for (const line of lines) {
    const heading = line.trim().replace(/^#{1,3}/, '').trimStart()
    const prefix = /^第[0-9一二三四五六七八九十百零〇两]+[章节约]/.exec(heading)
    if (prefix && heading.slice(prefix[0].length).trimStart().length <= 40) {
      flush()
      title = heading
      continue
    }
    buf.push(line)
  }
  flush()
  if (chapters.length <= 1 && countHan(src) > 6000) {
    const paras = splitParagraphs(src)
    const out: Array<{ title: string; body: string }> = []
    let cur: string[] = []
    let n = 1
    for (const p of paras) {
      cur.push(p.text)
      if (cur.join('').length >= 3000) {
        out.push({ title: `第${n}段（自动切分，无章标题）`, body: cur.join('\n') })
        cur = []
        n += 1
      }
    }
    if (cur.length) out.push({ title: `第${n}段（自动切分，无章标题）`, body: cur.join('\n') })
    return out
  }
  return chapters.length ? chapters : [{ title: '正文', body: src.trim() }]
}

export function analyzeReferenceText(text: string): ReferenceStudyResult {
  const src = String(text ?? '')
  if (!src.trim()) return { ok: false, chapters: [], evidence: [], notes: ['文本为空'], report: '文本为空' }
  const chapters = splitReferenceChapters(src)
  const takeaways: ReferenceChapterTakeaway[] = []
  const evidence: ReferenceEvidenceQuote[] = []
  const notes: string[] = []
  chapters.forEach((ch, i) => {
    const paras = splitParagraphs(ch.body)
    const first = (paras[0]?.text ?? '').slice(0, 120)
    const last = (paras[paras.length - 1]?.text ?? '').slice(-120)
    const t = tension(ch.body)
    const dr = dialogueRatio(ch.body)
    const take: ReferenceChapterTakeaway = {
      chapter: i + 1, title: ch.title || `第${i + 1}章`, chars: countHan(ch.body),
      openingQuote: first, endingQuote: last, tension: t, dialogueRatio: Number(dr.toFixed(2))
    }
    takeaways.push(take)
    if (first) evidence.push({ chapter: i + 1, quote: first, reason: '开篇切入方式（前 120 字）' })
    if (last) evidence.push({ chapter: i + 1, quote: last, reason: '章尾收束/钩子（后 120 字）' })
  })
  if (takeaways.some((t) => t.title.includes('自动切分'))) notes.push('未识别到「第N章」标题：已按约 3000 字自动切段，章号仅作分段编号。')
  const avg = takeaways.length ? Number((takeaways.reduce((a, t) => a + t.tension, 0) / takeaways.length).toFixed(2)) : 0
  const lines = [
    `参考小说证据化分析：${takeaways.length} 章 / ${takeaways.reduce((a, t) => a + t.chars, 0)} 汉字，平均张力 ${avg}`,
    ...takeaways.slice(0, 12).map((t) => `  · [${t.title}] ${t.chars} 字 张力 ${t.tension} 对话 ${(t.dialogueRatio * 100).toFixed(0)}%｜开篇「${t.openingQuote.slice(0, 32)}」｜章尾「${t.endingQuote.slice(-32)}」`),
    ...(notes.length ? notes.map((n) => `注：${n}`) : [])
  ]
  return { ok: true, chapters: takeaways, evidence: evidence.slice(0, 60), notes, report: lines.join('\n') }
}
