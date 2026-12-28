import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { countCJKChars } from './shared/text'

// v42 没有独立的版本来源字段。内部回执随章节级联删除，单版清理由 versionArchive 同步完成。
// operation_id = version-words:v1:<版本号>:<来源>:<AI 字数>:<人工字数>，不存正文或可编辑备注。
const namespace = 'version-words:'
// v42 普通保存只写入 64 位十六进制摘要，旧操作编号没有保留前缀。读取和清理均检查第二个标记。
const hashTag = 'vw1:'
type Words = { source: 'snapshot' | 'generated' | 'unknown'; ai: number; human: number }
const unknown: Words = { source: 'unknown', ai: 0, human: 0 }

export function isVersionWordsReceipt(operationId: string): boolean {
  return operationId.startsWith(namespace)
}

function prefix(versionId: number): string {
  return namespace + 'v1:' + versionId + ':'
}

function digest(chapterId: number, operationId: string, content: string): string {
  return hashTag + createHash('sha256').update(JSON.stringify([chapterId, operationId, content])).digest('hex')
}

function validCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}

/** 由版本写入方在同一事务内调用。人工编辑为累计量，不能截断至正文长度。 */
export function recordVersionWords(
  db: DatabaseSync, chapterId: number, versionId: number, content: string, source: Words['source']
): void {
  let words = unknown
  if (source === 'generated') words = { source, ai: countCJKChars(content), human: 0 }
  if (source === 'snapshot') {
    const current = db.prepare('SELECT ai_words, human_words FROM chapter WHERE id=? AND content=?')
      .get(chapterId, content) as { ai_words: number; human_words: number } | undefined
    if (current && validCount(current.ai_words) && validCount(current.human_words) &&
        (current.ai_words > 0 || current.human_words > 0)) {
      words = { source, ai: current.ai_words, human: current.human_words }
    }
  }
  const base = prefix(versionId) + [words.source, words.ai, words.human].join(':')
  // 版本已在本事务插入，写锁持有到来源落库。完全同名的旧操作也不能覆盖。
  const occupied = db.prepare('SELECT 1 FROM chapter_save_receipt WHERE chapter_id=? AND operation_id=?')
  let operationId = base
  for (let suffix = 1; occupied.get(chapterId, operationId); suffix++) operationId = base + ':' + suffix
  db.prepare('INSERT INTO chapter_save_receipt (chapter_id, operation_id, request_hash) VALUES (?, ?, ?)')
    .run(chapterId, operationId, digest(chapterId, operationId, content))
}

/** 缺失、重复、损坏或正文不匹配都按未知处理，不根据版本标签或备注猜测。 */
export function readVersionWords(db: DatabaseSync, chapterId: number, versionId: number, content: string): Words {
  const key = prefix(versionId)
  const rows = db.prepare(`SELECT operation_id, request_hash FROM chapter_save_receipt
    WHERE chapter_id=? AND operation_id GLOB ? AND request_hash GLOB ? LIMIT 2`)
    .all(chapterId, key + '*', hashTag + '*') as Array<{ operation_id: string; request_hash: string }>
  if (rows.length !== 1) return unknown
  const { operation_id: id, request_hash: hash } = rows[0]
  const match = /^(snapshot|generated):(\d+):(\d+)(?::[1-9]\d*)?$/.exec(id.slice(key.length))
  if (!match || hash !== digest(chapterId, id, content)) return unknown
  const ai = Number(match[2])
  const human = Number(match[3])
  if (!validCount(ai) || !validCount(human)) return unknown
  if (match[1] === 'generated') {
    if (human !== 0 || ai !== countCJKChars(content)) return unknown
    return { source: 'generated', ai, human }
  }
  return { source: 'snapshot', ai, human }
}

export function deleteVersionWords(db: DatabaseSync, chapterId: number, versionId: number): void {
  db.prepare('DELETE FROM chapter_save_receipt WHERE chapter_id=? AND operation_id GLOB ? AND request_hash GLOB ?')
    .run(chapterId, prefix(versionId) + '*', hashTag + '*')
}
