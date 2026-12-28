// 战役六（D175）：Finding 稳定标识（clean-room 自写）
// stableFactKey = <module>:<code>:<sha1(归一化引文或说明)[0..10]>；findingId = ch-<chapterId>-<sha1(stableFactKey)[0..12]>
// 同一章同一问题重复审读时保持稳定；正文/说明变化则自然变化，避免旧裁决误继承。
import { createHash } from 'node:crypto'

export function sha256Hex(text: string): string {
  return createHash('sha256').update(String(text ?? '')).digest('hex')
}

export function compactKeyPart(text: string): string {
  return String(text ?? '').replace(/\s+/g, '').toLowerCase()
}

export function makeStableFactKey(module: string, code: string, quoteOrMessage: string): string {
  const mod = String(module || 'unknown').trim() || 'unknown'
  const c = String(code || 'ISSUE').trim() || 'ISSUE'
  const digest = sha256Hex(`${mod}\u001f${c}\u001f${compactKeyPart(quoteOrMessage)}`).slice(0, 10)
  return `${mod}:${c}:${digest}`
}

export function makeFindingId(chapterId: number | null | undefined, stableFactKey: string): string {
  const ch = chapterId && Number.isFinite(Number(chapterId)) && Number(chapterId) > 0 ? Number(chapterId) : 0
  return `ch-${ch}-${sha256Hex(stableFactKey).slice(0, 12)}`
}

export function hashContent(text: string): string {
  return sha256Hex(String(text ?? ''))
}
