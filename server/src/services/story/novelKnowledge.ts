/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * story/novelKnowledge.ts —— 信息可见性分层接 Studio SQLite（规则账本 + 认知行）。
 *
 * 只读分析 + 显式写入（规则整表归一后保存；认知行追加）；不改正文。
 */
import type { DatabaseSync } from 'node:sqlite'
import {
  normalizeVisibilityRules, deriveKnowledge, auditKnowledge, buildKnowledgePack, scanKnowledgeText,
  type VisibilityLedger, type CognitionRow,
} from './knowledge'
import { loadOrderedNovelChapters } from '../consistency/novelChapters'

export function getKnowledgeLedger(db: DatabaseSync, novelId: number): VisibilityLedger {
  try {
    const row = db.prepare('SELECT ledger_json FROM knowledge_ledger WHERE novel_id = ?').get(novelId) as { ledger_json: string } | undefined
    const raw = row ? JSON.parse(row.ledger_json || '{}') : {}
    return normalizeVisibilityRules(raw)
  } catch {
    return normalizeVisibilityRules({})
  }
}

export function saveKnowledgeLedger(
  db: DatabaseSync,
  novelId: number,
  raw: unknown
): { ok: boolean; problems: Array<{ code: string; row: number; message: string }>; rules: number; groups: number } {
  const norm = normalizeVisibilityRules(raw)
  if (norm.problems.length > 0) return { ok: false, problems: norm.problems, rules: 0, groups: 0 }
  // 公开档不存 audience（规范化后再读回时公开档不接受受众字段）
  const rules = norm.rules.map((r) => {
    if (r.scope !== '公开') return r
    const copy: Record<string, unknown> = { ...r }
    delete copy.audience
    return copy as unknown as typeof r
  })
  const ledger = { version: 1, groups: norm.groups, rules }
  db.prepare(
    `INSERT INTO knowledge_ledger (novel_id, ledger_json, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(novel_id) DO UPDATE SET ledger_json = excluded.ledger_json, updated_at = datetime('now')`
  ).run(novelId, JSON.stringify(ledger))
  return { ok: true, problems: [], rules: norm.rules.length, groups: Object.keys(norm.groups).length }
}

export function listCognition(db: DatabaseSync, novelId: number, chapter?: number): CognitionRow[] {
  try {
    const rows = (chapter !== undefined
      ? db.prepare('SELECT subject, info, verb, chapter, via, note FROM cognition WHERE novel_id = ? AND chapter <= ? ORDER BY chapter, id').all(novelId, chapter)
      : db.prepare('SELECT subject, info, verb, chapter, via, note FROM cognition WHERE novel_id = ? ORDER BY chapter, id').all(novelId)) as unknown as Array<Record<string, unknown>>
    return rows.map((r) => ({
      subject: String(r.subject ?? ''),
      info: String(r.info ?? ''),
      verb: r.verb === 'doesNotKnow' ? 'doesNotKnow' : 'knows',
      chapter: Number(r.chapter ?? 0),
      via: String(r.via ?? ''),
      note: String(r.note ?? ''),
    }))
  } catch {
    return []
  }
}

export function addCognition(
  db: DatabaseSync,
  novelId: number,
  items: Array<{ subject?: unknown; info?: unknown; verb?: unknown; chapter?: unknown; via?: unknown; note?: unknown }>
): { ok: boolean; added: number; problems: string[] } {
  const problems: string[] = []
  const valid: Array<{ subject: string; info: string; verb: string; chapter: number; via: string; note: string }> = []
  items.forEach((it, i) => {
    const subject = String(it?.subject ?? '').trim().slice(0, 80)
    const info = String(it?.info ?? '').trim().slice(0, 500)
    const verb = it?.verb === 'doesNotKnow' ? 'doesNotKnow' : it?.verb === 'knows' || it?.verb === undefined ? 'knows' : ''
    const chapter = Number.isInteger(Number(it?.chapter)) && Number(it?.chapter) > 0 ? Number(it?.chapter) : 0
    if (!subject) problems.push(`第 ${i + 1} 条缺 subject`)
    if (!info) problems.push(`第 ${i + 1} 条缺 info`)
    if (!verb) problems.push(`第 ${i + 1} 条 verb 必须是 knows / doesNotKnow`)
    if (subject && info && verb) {
      valid.push({ subject, info, verb, chapter, via: String(it?.via ?? '').trim().slice(0, 120), note: String(it?.note ?? '').trim().slice(0, 300) })
    }
  })
  if (problems.length > 0) return { ok: false, added: 0, problems }
  const ins = db.prepare('INSERT INTO cognition (novel_id, subject, info, verb, chapter, via, note) VALUES (?, ?, ?, ?, ?, ?, ?)')
  db.exec('BEGIN')
  try {
    for (const v of valid) ins.run(novelId, v.subject, v.info, v.verb, v.chapter, v.via, v.note)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return { ok: true, added: valid.length, problems: [] }
}

/** 某章涉及的角色名：出场（正文提及）+ 名册中全部（缺省用全名册） */
function chapterCast(db: DatabaseSync, novelId: number, text: string): string[] {
  let names: string[] = []
  try {
    names = (db.prepare('SELECT name FROM character WHERE novel_id = ? ORDER BY id').all(novelId) as unknown as Array<{ name: string }>)
      .map((r) => r.name).filter((n) => n && n.trim().length >= 2)
  } catch {
    names = []
  }
  const present = names.filter((n) => text.includes(n))
  return present.length ? present : names
}

/** 全量知识层报告（规则 + 漂移/冲突审计 + 写前知识包 + 正文命中扫描）。 */
export function knowledgeReport(
  db: DatabaseSync,
  novelId: number,
  options: { chapter?: number } = {}
): Record<string, unknown> {
  const ledger = getKnowledgeLedger(db, novelId)
  const rows = loadOrderedNovelChapters(db, novelId)
  const total = rows.length
  const at = options.chapter !== undefined && options.chapter >= 1 && options.chapter <= total ? options.chapter : total
  const chapterRow = rows[at - 1]
  const body = String(chapterRow?.content ?? '')
  const cast = chapterCast(db, novelId, body)
  const cognition = listCognition(db, novelId)
  const derived = deriveKnowledge(ledger, { cognition, cast, chapter: at })
  const audit = auditKnowledge(ledger, { cognition, cast, chapter: at })
  const pack = buildKnowledgePack(ledger, { cognition, cast, chapter: at })
  const scan = scanKnowledgeText(ledger, { text: body, chapter: at, cast, cognition })
  return {
    ok: true,
    novelId,
    chapter: at,
    rules: ledger.rules,
    groups: ledger.groups,
    problems: ledger.problems,
    cognition: cognition.length,
    derived,
    audit,
    pack,
    scan,
  }
}

/** 写前注入用：本章信息边界文本（没有受限规则时返回空串）。chapterId 为章节 DB id。 */
export function knowledgeBlockForChapter(db: DatabaseSync, novelId: number, chapterId: number): string {
  try {
    const ledger = getKnowledgeLedger(db, novelId)
    if (ledger.rules.filter((r) => r.scope !== '公开').length === 0) return ''
    // 长篇纪律：只查当前章排序键、正文与「之前有正文章数」，不把全书正文读进内存（800 章 ~60ms/次）
    const cur = db
      .prepare(
        `SELECT c.id, c.content, COALESCE(v.order_index, 999999) AS ord
         FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id
         WHERE c.novel_id = ? AND c.id = ?`
      )
      .get(novelId, chapterId) as { id: number; content: string; ord: number } | undefined
    if (!cur || cur.content === '') return ''
    const before = db
      .prepare(
        `SELECT COUNT(*) AS c
         FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id
         WHERE c.novel_id = ? AND c.content != '' AND c.id != ?
           AND (
             COALESCE(v.order_index, 999999) < ?
             OR (COALESCE(v.order_index, 999999) = ? AND c.id < ?)
           )`
      )
      .get(novelId, cur.id, cur.ord, cur.ord, cur.id) as { c: number }
    const chapter = Number(before?.c ?? 0) + 1
    const body = String(cur.content ?? '')
    const cast = chapterCast(db, novelId, body)
    const pack = buildKnowledgePack(ledger, { cognition: listCognition(db, novelId), cast, chapter })
    if (!pack.text) return ''
    return `【信息边界（章节写作必须遵守）】\n${pack.text}`
  } catch {
    return ''
  }
}
