import type { DatabaseSync } from 'node:sqlite'
import { createInspiration } from '../inspire/inspirations.ts'

// 战役四（D170）：参考书证据化拆书（TXT/EPUB 预检 → 范围/批次 → 观察/假设/机制卡 9 字段 + noCopy + 证据偏移校验）
export interface RefChapter { index: number; title: string; start: number; end: number; chars: number }
export interface RefObservation { kind: string; summary: string; evidenceQuote: string; chapterIndex: number }
export interface RefHypothesis { text: string; basis: string }
export interface RawMechanism {
  title: string; observation: string; explanation: string; expectation: string; choicesConsequences: string
  conditions: string; failures: string; questions: string; noCopy: string; evidenceQuote: string
}
export interface RawBatch { observations: RefObservation[]; hypotheses: RefHypothesis[]; mechanisms: RawMechanism[] }
export interface StoredBatch {
  index: number; chapterFrom: number; chapterTo: number; start: number; end: number; chars: number
  status: 'ok' | 'failed'; failedReason?: string; observations: RefObservation[]; hypotheses: RefHypothesis[]
}

export function precheckReference(filename: string, text: string): {
  title: string; filename: string; encoding: string; totalChars: number; chapters: RefChapter[]; warnings: string[]
} {
  const src = String(text ?? '')
  const title = filename.replace(/\.(txt|md|markdown|epub)$/i, '') || '未命名参考书'
  const warnings: string[] = []
  if (!src.trim()) throw Object.assign(new Error('文件内容为空'), { status: 400 })
  // 缩进只在本行匹配，连续空行各自只扫描一次，仍保留原文偏移。
  const re = /(?:^|\n)[^\S\n]*(第[零一二三四五六七八九十百千0-9]{1,8}[章节卷回][^\n]{0,40})/g
  const hits: Array<{ title: string; pos: number }> = []
  let m: RegExpExecArray | null
  while ((m = re.exec(src)) !== null) {
    hits.push({ title: m[1].trim(), pos: m.index + (m[0].length - m[1].length) })
  }
  const chapters: RefChapter[] = []
  if (hits.length >= 2) {
    for (let i = 0; i < hits.length; i++) {
      const start = hits[i].pos
      const end = i + 1 < hits.length ? hits[i + 1].pos : src.length
      chapters.push({ index: i + 1, title: hits[i].title, start, end, chars: src.slice(start, end).trim().length })
    }
  } else {
    warnings.push('未识别到多章标题，按固定 8000 字切块预检')
    let start = 0
    let idx = 1
    while (start < src.length) {
      const end = Math.min(src.length, start + 8000)
      chapters.push({ index: idx, title: `片段 ${idx}`, start, end, chars: src.slice(start, end).trim().length })
      start = end
      idx += 1
    }
  }
  const hasGarbled = (src.match(/\uFFFD/g) ?? []).length
  if (hasGarbled > 0) warnings.push(`检测到 ${hasGarbled} 处替换字符（可能编码异常），建议另存 UTF-8 后重试`)
  return { title, filename, encoding: 'utf-8', totalChars: src.length, chapters, warnings }
}

export function validateMechanismEvidence(fullText: string, quote: string, offset: number): { ok: boolean; reason?: string } {
  const q = String(quote ?? '')
  if (!q.trim()) return { ok: false, reason: '证据引文为空' }
  if (q.length > 300) return { ok: false, reason: '证据引文超过 300 字' }
  if (!Number.isInteger(offset) || offset < 0) return { ok: false, reason: '证据偏移非法' }
  if (fullText.slice(offset, offset + q.length) !== q) return { ok: false, reason: '证据引文与偏移不匹配' }
  return { ok: true }
}

function sentencesWithOffset(text: string, base: number): Array<{ text: string; offset: number }> {
  const out: Array<{ text: string; offset: number }> = []
  const re = /[^。！？!?\n]+[。！？!?]?/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const raw = m[0]
    const lead = raw.length - raw.trimStart().length
    const t = raw.trim()
    if (t.length >= 8 && t.length <= 280) out.push({ text: t, offset: base + m.index + lead })
  }
  return out
}

/** 零模型确定性批次分析器（可注入替换用于测试失败批） */
export function analyzeBatchDeterministic(batchText: string, batchStart: number, chapterIndex: number): RawBatch {
  const sents = sentencesWithOffset(batchText, batchStart).slice(0, 6)
  const kinds = ['event', 'disclosure', 'knowledge', 'relationship', 'rhythm']
  const observations: RefObservation[] = sents.slice(0, 4).map((s, i) => ({
    kind: kinds[i % kinds.length],
    summary: `本批观察：${s.text.slice(0, 28)}…（记录其信息释放/节奏/关系作用）`,
    evidenceQuote: s.text,
    chapterIndex
  }))
  const hypotheses: RefHypothesis[] = sents.slice(0, 2).map((s) => ({
    text: `作者可能通过「${s.text.slice(0, 16)}…」制造期待或信息差`,
    basis: s.text.slice(0, 60)
  }))
  const titles = ['物件证词递进', '信息差悬念', '章末钩子', '对话潜台词', '节奏对比']
  const mechanisms: RawMechanism[] = sents.slice(0, 2).map((s, i) => ({
    title: titles[(chapterIndex + i) % titles.length],
    observation: `原作用「${s.text.slice(0, 40)}」推进信息释放。`,
    explanation: '用具体物件/动作承载信息，让读者与角色同步或错位获知。',
    expectation: '读者期待下一段解释或反转，愿意继续翻页。',
    choicesConsequences: '人物为查明真相选择靠近危险，后果是暴露自身。',
    conditions: '需要前文已有可回收的物件或约定。',
    failures: '若线索无后续回收或解释过量，会变成故弄玄虚。',
    questions: '同样的信息差能否换成行业细节或关系秘密？',
    noCopy: '不得照搬原作人物名、专有名词、具体情节与标志性句子，只迁移结构。',
    evidenceQuote: s.text
  }))
  return { observations, hypotheses, mechanisms }
}

function batchesFor(
  text: string, chapters: RefChapter[], from: number, to: number, batchSize: number
): Array<{ index: number; chapterFrom: number; chapterTo: number; start: number; end: number; chars: number }> {
  const selected = chapters.filter((c) => c.index >= from && c.index <= to)
  if (selected.length === 0) throw Object.assign(new Error('所选章节范围为空'), { status: 400 })
  const out: Array<{ index: number; chapterFrom: number; chapterTo: number; start: number; end: number; chars: number }> = []
  let cur: { chapterFrom: number; chapterTo: number; start: number; end: number } | null = null
  for (const ch of selected) {
    if (!cur) cur = { chapterFrom: ch.index, chapterTo: ch.index, start: ch.start, end: ch.end }
    else if (cur && ch.end - cur.start <= batchSize) cur = { chapterFrom: cur.chapterFrom, chapterTo: ch.index, start: cur.start, end: ch.end }
    else {
      if (!cur) break
      out.push({ index: out.length, chapterFrom: cur.chapterFrom, chapterTo: cur.chapterTo, start: cur.start, end: cur.end, chars: text.slice(cur.start, cur.end).trim().length })
      cur = { chapterFrom: ch.index, chapterTo: ch.index, start: ch.start, end: ch.end }
    }
  }
  if (cur) out.push({ index: out.length, ...cur, chars: text.slice(cur.start, cur.end).trim().length })
  // 单章超长时再切块
  const split: typeof out = []
  for (const b of out) {
    if (b.end - b.start <= batchSize * 2) { split.push({ ...b, index: split.length }); continue }
    for (let s = b.start; s < b.end; s += batchSize) {
      const e = Math.min(b.end, s + batchSize)
      split.push({ index: split.length, chapterFrom: b.chapterFrom, chapterTo: b.chapterTo, start: s, end: e, chars: text.slice(s, e).trim().length })
    }
  }
  return split
}

export async function runReferenceAnalysis(
  db: DatabaseSync,
  input: { filename: string; text: string; fromChapter?: number; toChapter?: number; batchSize?: number; llm?: boolean },
  opts: { analyzer?: (batchText: string, batchStart: number, chapterIndex: number) => RawBatch | Promise<RawBatch> } = {}
): Promise<{ bookId: number; totalChars: number; selectedChars: number; okChars: number; coverage: number; batches: StoredBatch[]; mechanisms: Array<Record<string, unknown>> }> {
  const pre = precheckReference(input.filename, input.text)
  const text = input.text
  const from = Math.max(1, input.fromChapter ?? 1)
  const to = Math.min(pre.chapters.length, input.toChapter ?? pre.chapters.length)
  const batchSize = Math.max(2000, Math.min(40_000, input.batchSize ?? 8000))
  const ranges = batchesFor(text, pre.chapters, from, to, batchSize)
  const analyzer = opts.analyzer ?? analyzeBatchDeterministic
  const rid = db.prepare('INSERT INTO reference_book (title, filename, encoding, total_chars, chapters_json) VALUES (?, ?, ?, ?, ?)').run(
    pre.title, input.filename, pre.encoding, pre.totalChars, '{}'
  )
  const bookId = Number(rid.lastInsertRowid)
  const stored: StoredBatch[] = []
  const mechanismsOut: Array<Record<string, unknown>> = []
  let okChars = 0
  for (const r of ranges) {
    const batchText = text.slice(r.start, r.end)
    const batch: StoredBatch = {
      index: r.index, chapterFrom: r.chapterFrom, chapterTo: r.chapterTo, start: r.start, end: r.end, chars: r.chars,
      status: 'ok', observations: [], hypotheses: []
    }
    try {
      if (!batchText.trim()) throw new Error('批次正文为空')
      const res = await analyzer(batchText, r.start, r.chapterFrom)
      for (const mech of res.mechanisms) {
        const q = String(mech.evidenceQuote ?? '')
        const off = text.indexOf(q, r.start)
        if (off < r.start || off >= r.end) throw new Error(`机制卡证据不在本批范围内：${mech.title}`)
        const v = validateMechanismEvidence(text, q, off)
        if (!v.ok) throw new Error(`证据校验失败：${v.reason}`)
        ;(mech as unknown as { __offset?: number }).__offset = off
      }
      batch.observations = res.observations ?? []
      batch.hypotheses = res.hypotheses ?? []
      okChars += r.chars
      for (const mech of res.mechanisms) {
        const off = Number((mech as unknown as { __offset?: number }).__offset ?? text.indexOf(mech.evidenceQuote))
        const mrid = db.prepare(
          `INSERT INTO reference_mechanism
            (book_id, batch_index, title, tags_json, observation, explanation, expectation, choices_consequences, conditions, failures, questions, no_copy, unknowns, evidence_quote, evidence_offset, chapter_index, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`
        ).run(
          bookId, r.index, mech.title, JSON.stringify(['拆书机制', pre.title]), mech.observation, mech.explanation, mech.expectation,
          mech.choicesConsequences, mech.conditions, mech.failures, mech.questions, mech.noCopy ? 1 : 0, '', mech.evidenceQuote, off, r.chapterFrom
        )
        mechanismsOut.push({ id: Number(mrid.lastInsertRowid), batchIndex: r.index, ...mech, evidenceOffset: off })
      }
    } catch (e) {
      batch.status = 'failed'
      batch.failedReason = e instanceof Error ? e.message : String(e)
    }
    stored.push(batch)
  }
  const selectedChars = ranges.reduce((a, r) => a + r.chars, 0)
  const coverage = selectedChars > 0 ? Number((okChars / selectedChars).toFixed(4)) : 0
  db.prepare('UPDATE reference_book SET chapters_json = ? WHERE id = ?').run(
    JSON.stringify({ chapters: pre.chapters, batches: stored, coverage: { totalChars: pre.totalChars, selectedChars, okChars, ratio: coverage } }),
    bookId
  )
  return { bookId, totalChars: pre.totalChars, selectedChars, okChars, coverage, batches: stored, mechanisms: mechanismsOut }
}

export function getReferenceBook(db: DatabaseSync, bookId: number): {
  book: { id: number; title: string; filename: string; totalChars: number; chapters: RefChapter[]; batches: StoredBatch[]; coverage: { totalChars: number; selectedChars: number; okChars: number; ratio: number } }
  mechanisms: Array<Record<string, unknown>>
} {
  const row = db.prepare('SELECT * FROM reference_book WHERE id = ?').get(bookId) as Record<string, unknown> | undefined
  if (!row) throw Object.assign(new Error('参考书不存在'), { status: 404 })
  let meta: { chapters?: RefChapter[]; batches?: StoredBatch[]; coverage?: { totalChars: number; selectedChars: number; okChars: number; ratio: number } } = {}
  try { meta = JSON.parse(String(row.chapters_json || '{}')) } catch { meta = {} }
  const mechanisms = db.prepare('SELECT * FROM reference_mechanism WHERE book_id = ? ORDER BY id').all(bookId) as Array<Record<string, unknown>>
  return {
    book: {
      id: Number(row.id), title: String(row.title), filename: String(row.filename), totalChars: Number(row.total_chars),
      chapters: meta.chapters ?? [], batches: meta.batches ?? [],
      coverage: meta.coverage ?? { totalChars: Number(row.total_chars), selectedChars: 0, okChars: 0, ratio: 0 }
    },
    mechanisms
  }
}

export async function retryFailedBatches(
  db: DatabaseSync, bookId: number, text: string,
  opts: { analyzer?: (batchText: string, batchStart: number, chapterIndex: number) => RawBatch | Promise<RawBatch> } = {}
): Promise<{ retried: number; succeeded: number; coverage: number; failed: number }> {
  const row = db.prepare('SELECT chapters_json FROM reference_book WHERE id = ?').get(bookId) as { chapters_json: string } | undefined
  if (!row) throw Object.assign(new Error('参考书不存在'), { status: 404 })
  const meta = JSON.parse(row.chapters_json || '{}') as { chapters?: RefChapter[]; batches?: StoredBatch[]; coverage?: Record<string, number> }
  const batches = meta.batches ?? []
  const analyzer = opts.analyzer ?? analyzeBatchDeterministic
  let retried = 0
  let ok = 0
  let failed = 0
  let okChars = 0
  for (const b of batches) {
    if (b.status === 'ok') { okChars += b.chars; continue }
    retried += 1
    const batchText = text.slice(b.start, b.end)
    try {
      const res = await analyzer(batchText, b.start, b.chapterFrom)
      for (const mech of res.mechanisms) {
        const off = text.indexOf(mech.evidenceQuote, b.start)
        if (off < b.start || off >= b.end) throw new Error('证据不在本批范围内')
        const v = validateMechanismEvidence(text, mech.evidenceQuote, off)
        if (!v.ok) throw new Error(v.reason ?? '证据校验失败')
      }
      b.status = 'ok'; b.failedReason = undefined; b.observations = res.observations; b.hypotheses = res.hypotheses
      for (const mech of res.mechanisms) {
        const off = text.indexOf(mech.evidenceQuote, b.start)
        db.prepare(
          `INSERT INTO reference_mechanism
            (book_id, batch_index, title, tags_json, observation, explanation, expectation, choices_consequences, conditions, failures, questions, no_copy, unknowns, evidence_quote, evidence_offset, chapter_index, status)
           VALUES (?, ?, ?, '["拆书机制"]', ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, 'active')`
        ).run(bookId, b.index, mech.title, mech.observation, mech.explanation, mech.expectation, mech.choicesConsequences,
          mech.conditions, mech.failures, mech.questions, mech.noCopy ? 1 : 0, mech.evidenceQuote, off, b.chapterFrom)
      }
      okChars += b.chars
      ok += 1
    } catch (e) {
      b.status = 'failed'; b.failedReason = e instanceof Error ? e.message : String(e)
      failed += 1
    }
  }
  const selectedChars = Number(meta.coverage?.selectedChars ?? batches.reduce((a, b) => a + b.chars, 0))
  const ratio = selectedChars > 0 ? Number((okChars / selectedChars).toFixed(4)) : 0
  db.prepare('UPDATE reference_book SET chapters_json = ? WHERE id = ?').run(
    JSON.stringify({ ...meta, batches, coverage: { ...(meta.coverage ?? {}), okChars, ratio } }), bookId
  )
  return { retried, succeeded: ok, coverage: ratio, failed }
}

export function mechanismToInspiration(db: DatabaseSync, mechanismId: number): { inspirationId: number } {
  const m = db.prepare('SELECT m.*, b.title AS book_title FROM reference_mechanism m JOIN reference_book b ON b.id = m.book_id WHERE m.id = ?').get(mechanismId) as
    Record<string, unknown> | undefined
  if (!m) throw Object.assign(new Error('机制卡不存在'), { status: 404 })
  const insp = createInspiration(db, {
    title: `拆书机制：${String(m.title)}`,
    body: `${String(m.observation)}\n\n${String(m.explanation)}\n\n不可照搬：${String(m.no_copy ? '已标注 noCopy' : '需自行改写')}`,
    tags: ['拆书机制'],
    source: 'reference',
    reference: { bookId: Number(m.book_id), bookTitle: String(m.book_title ?? ''), mechanismId, version: 1 }
  })
  return { inspirationId: insp.id }
}

export function mechanismToCraftCard(db: DatabaseSync, mechanismId: number): { cardId: number } {
  const m = db.prepare('SELECT m.*, b.title AS book_title FROM reference_mechanism m JOIN reference_book b ON b.id = m.book_id WHERE m.id = ?').get(mechanismId) as
    Record<string, unknown> | undefined
  if (!m) throw Object.assign(new Error('机制卡不存在'), { status: 404 })
  const code = `ref_${mechanismId}`
  const existing = db.prepare('SELECT id FROM craft_card WHERE code = ?').get(code) as { id: number } | undefined
  if (existing) return { cardId: existing.id }
  const rid = db.prepare(
    `INSERT INTO craft_card (code, category, title, keywords, intend_phrases, genres_json, instruction, summary, detail, good_example, bad_example, pitfalls, extra_json, source, status, weight)
     VALUES (?, '拆书机制', ?, ?, ?, '["通用"]', ?, ?, ?, ?, ?, ?, ?, 'reference', 'active', 1)`
  ).run(
    code, `拆书机制 · ${String(m.title)}`, `拆书,${String(m.title)}`, String(m.title),
    String(m.explanation ?? ''), String(m.observation ?? '').slice(0, 200), String(m.observation ?? ''),
    String(m.expectation ?? ''), String(m.failures ?? ''), String(m.no_copy ? '不可照搬项见机制卡' : ''),
    JSON.stringify({ reference: { bookId: Number(m.book_id), mechanismId } })
  )
  return { cardId: Number(rid.lastInsertRowid) }
}
