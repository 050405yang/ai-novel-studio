// 战役五（D174）：发布资料（publish kit）字段读写、生成建议与降级、平台选择
// 许可说明：字段结构参考 oh-story story-publish/SKILL.md:11-17,48-63 与 fanqie.md:5,21-34（MIT）及
// AI-Novel-Writing-Assistant brief.ts:83-131（AGPL-3.0，仅字段分类思路）；本文件文案/实现全部自写。
import type { DatabaseSync } from 'node:sqlite'
import { callLlmJson } from '../jsonSafe'
import { getPromptTemplate, renderPromptTemplate } from '../../prompts/promptAsset'
import { PUBLISH_PROMPT_SEEDS } from '../../prompts/seedAssets'
import {
  getPlatformProfile, isValidProfileKey, listPlatformProfiles, platformBriefVars,
  PLATFORM_RULE_NOTICE, type PlatformKey, type PlatformProfile
} from '../../data/platformProfiles'
import { charLen, formatCheck, type CheckChapterInput, type PublishCheckOutput } from './formatCheck'

export type PublishFieldStatus = 'suggested' | 'confirmed' | 'needs_verify' | 'blank'
export const PUBLISH_FIELD_STATUSES: PublishFieldStatus[] = ['suggested', 'confirmed', 'needs_verify', 'blank']
export interface PublishFieldDef { key: string; label: string; kind: 'text' | 'textarea' | 'lines' | 'platform'; hint: string }
export const PUBLISH_FIELD_DEFS: PublishFieldDef[] = [
  { key: 'book_title', label: '书名', kind: 'text', hint: '平台书名长度与符号以 profile 参考规则为准' },
  { key: 'alt_titles', label: '备选书名', kind: 'lines', hint: '每行一个备选书名，便于平台审核不过时替换' },
  { key: 'logline', label: '一句话卖点', kind: 'text', hint: '≤40 字，突出主角、金手指或核心悬念' },
  { key: 'blurb', label: '简介', kind: 'textarea', hint: '按平台参考字数区间填写，写清主角/目标/阻碍/看点' },
  { key: 'tags', label: '标签', kind: 'text', hint: '用逗号或顿号分隔，数量与长度按平台参考规则' },
  { key: 'protagonist_name', label: '主角名', kind: 'text', hint: '主角名长度按平台参考规则（常见 ≤5 字）' },
  { key: 'platform', label: '目标平台', kind: 'platform', hint: '选定后用于格式检查、导出拦截与上下文注入' },
  { key: 'pitch', label: '一句话推介', kind: 'text', hint: '≤80 字，用于封面/推荐位文案' },
  { key: 'platform_fit', label: '平台适配说明', kind: 'textarea', hint: '说明为什么适合该平台读者与节奏' }
]
export const PUBLISH_FIELD_KEYS = PUBLISH_FIELD_DEFS.map((d) => d.key)

export interface PublishFieldRow {
  key: string; label: string; value: string; status: PublishFieldStatus; source: string
  updatedAt: string; kind: PublishFieldDef['kind']; hint: string
}
export interface PublishKitData {
  ok: true
  novelId: number
  fields: PublishFieldRow[]
  platform: PlatformKey
  profile: PlatformProfile
  platforms: ReturnType<typeof listPlatformProfiles>
  ruleNotice: string
  statuses: PublishFieldStatus[]
}
export interface PublishFieldInput { key: string; value?: string; status?: string; source?: string }

const err = (message: string, status = 400): Error => Object.assign(new Error(message), { status })

function parseStatus(v: unknown, fallback: PublishFieldStatus): PublishFieldStatus {
  return typeof v === 'string' && (PUBLISH_FIELD_STATUSES as string[]).includes(v) ? (v as PublishFieldStatus) : fallback
}
function parseSource(v: unknown, fallback = ''): string {
  return typeof v === 'string' && ['author', 'ai', 'rule', ''].includes(v) ? v : fallback
}

export function publishPlatformKey(db: DatabaseSync, novelId: number): PlatformKey {
  const row = db.prepare("SELECT value FROM publish_field WHERE novel_id = ? AND key = 'platform'").get(novelId) as { value?: string } | undefined
  return isValidProfileKey(row?.value) ? row.value : 'generic'
}

export function publishFieldsMap(db: DatabaseSync, novelId: number): Record<string, string> {
  const rows = db.prepare('SELECT key, value FROM publish_field WHERE novel_id = ?').all(novelId) as Array<{ key: string; value: string }>
  const out: Record<string, string> = {}
  for (const r of rows) out[r.key] = String(r.value ?? '')
  return out
}

export function getPublishKit(db: DatabaseSync, novelId: number): PublishKitData {
  const rows = db.prepare('SELECT key, value, status, source, updated_at FROM publish_field WHERE novel_id = ?').all(novelId) as Array<{
    key: string; value: string; status: string; source: string; updated_at: string
  }>
  const byKey = new Map(rows.map((r) => [r.key, r]))
  const fields: PublishFieldRow[] = PUBLISH_FIELD_DEFS.map((def) => {
    const r = byKey.get(def.key)
    return {
      key: def.key, label: def.label, kind: def.kind, hint: def.hint,
      value: String(r?.value ?? ''),
      status: parseStatus(r?.status, 'blank'),
      source: String(r?.source ?? ''),
      updatedAt: String(r?.updated_at ?? '')
    }
  })
  const platform = publishPlatformKey(db, novelId)
  return {
    ok: true, novelId, fields, platform, profile: getPlatformProfile(platform),
    platforms: listPlatformProfiles(), ruleNotice: PLATFORM_RULE_NOTICE, statuses: PUBLISH_FIELD_STATUSES
  }
}

function upsertField(db: DatabaseSync, novelId: number, key: string, value: string, status: PublishFieldStatus, source: string): void {
  db.prepare(
    `INSERT INTO publish_field (novel_id, key, value, status, source, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(novel_id, key) DO UPDATE SET
       value = excluded.value, status = excluded.status, source = excluded.source, updated_at = datetime('now')`
  ).run(novelId, key, value, status, source)
}

export function savePublishKit(
  db: DatabaseSync,
  novelId: number,
  input: { fields?: PublishFieldInput[]; platform?: string }
): PublishKitData {
  const fields = input.fields ?? []
  for (const f of fields) {
    if (!PUBLISH_FIELD_KEYS.includes(f.key)) throw err(`未知发布字段：${f.key}`)
    if (f.value !== undefined && (typeof f.value !== 'string' || f.value.length > 8000)) throw err(`字段 ${f.key} 内容过长或类型错误`)
    if (f.status !== undefined && !(PUBLISH_FIELD_STATUSES as string[]).includes(f.status)) throw err(`未知字段状态：${f.status}`)
    if (f.source !== undefined && !['author', 'ai', 'rule', ''].includes(f.source)) throw err(`未知来源：${f.source}`)
  }
  if (input.platform !== undefined && !isValidProfileKey(input.platform)) throw err('未知平台：可选 generic/fanqie/qidian/jinjiang/zhihu')
  db.exec('BEGIN')
  try {
    for (const f of fields) {
      const existing = db.prepare('SELECT value, status, source FROM publish_field WHERE novel_id = ? AND key = ?').get(novelId, f.key) as
        | { value: string; status: string; source: string } | undefined
      const value = f.value !== undefined ? f.value : String(existing?.value ?? '')
      const fallbackStatus: PublishFieldStatus = value.trim() ? (f.source === 'author' ? 'confirmed' : 'suggested') : 'blank'
      const status = parseStatus(f.status, parseStatus(existing?.status, fallbackStatus))
      const source = parseSource(f.source, String(existing?.source ?? ''))
      upsertField(db, novelId, f.key, value, status, source)
    }
    if (input.platform !== undefined) {
      upsertField(db, novelId, 'platform', input.platform, 'confirmed', 'author')
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  return getPublishKit(db, novelId)
}

export function adoptPublishField(db: DatabaseSync, novelId: number, key: string, source = 'author'): PublishFieldRow {
  if (!PUBLISH_FIELD_KEYS.includes(key)) throw err(`未知发布字段：${key}`)
  const row = db.prepare('SELECT value FROM publish_field WHERE novel_id = ? AND key = ?').get(novelId, key) as { value: string } | undefined
  if (!row) throw err('该字段还没有可采纳的建议值，请先生成或填写', 404)
  const src = source === 'ai' ? 'ai' : 'author'
  db.prepare("UPDATE publish_field SET status = 'confirmed', source = ?, updated_at = datetime('now') WHERE novel_id = ? AND key = ?").run(src, novelId, key)
  const kit = getPublishKit(db, novelId)
  return kit.fields.find((f) => f.key === key)!
}

export function buildPlatformBrief(db: DatabaseSync, profile: PlatformProfile): string {
  const tpl = getPromptTemplate(db, 'platform_brief', PUBLISH_PROMPT_SEEDS.platform_brief)
  return renderPromptTemplate(tpl, platformBriefVars(profile)).trim()
}

/** 上下文/审读/规划注入用：仅当作者选定具体平台时返回；未选平台返回 null（不污染通用链路） */
export function publishPlatformBlockForNovel(db: DatabaseSync, novelId: number): string | null {
  const key = publishPlatformKey(db, novelId)
  if (key === 'generic') return null
  return buildPlatformBrief(db, getPlatformProfile(key))
}

interface NovelMaterial {
  title: string; genre: string; sellingPoint: string; summary: string
  first30Promise: string; protagonistName: string; inspiration: string
}

function readNovelMaterial(db: DatabaseSync, novelId: number): NovelMaterial {
  const novel = db.prepare('SELECT title, inspiration, framing_json FROM novel WHERE id = ?').get(novelId) as
    | { title?: string; inspiration?: string; framing_json?: string } | undefined
  if (!novel) throw err('novel not found', 404)
  let framing: Record<string, unknown> = {}
  try { const parsed = JSON.parse(novel.framing_json || '{}'); if (parsed && typeof parsed === 'object') framing = parsed as Record<string, unknown> } catch { framing = {} }
  const ch = db.prepare("SELECT name FROM character WHERE novel_id = ? ORDER BY CASE status WHEN 'roster' THEN 0 ELSE 1 END, id LIMIT 1").get(novelId) as { name?: string } | undefined
  return {
    title: String(novel.title ?? '').trim(),
    genre: String(framing.genre ?? '').trim(),
    sellingPoint: String(framing.sellingPoint ?? framing.logline ?? '').trim(),
    summary: String(framing.summary ?? '').trim(),
    first30Promise: String(framing.first30Promise ?? '').trim(),
    protagonistName: String(ch?.name ?? '').trim(),
    inspiration: String(novel.inspiration ?? '').trim()
  }
}

interface GeneratedPayload {
  titles: Array<{ title: string; reason: string }>
  book_title: string
  alt_titles: string[]
  logline: string
  blurb: string
  tags: string[]
  protagonist_name: string
  pitch: string
  platform_fit: string
}

function normalizeGenerated(obj: unknown): GeneratedPayload | null {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  const r = obj as Record<string, unknown>
  const rawTitles = Array.isArray(r.titles) ? r.titles : []
  const titles: Array<{ title: string; reason: string }> = []
  for (const t of rawTitles) {
    if (typeof t === 'string' && t.trim()) titles.push({ title: t.trim(), reason: '' })
    else if (t && typeof t === 'object') {
      const x = t as Record<string, unknown>
      const title = String(x.title ?? '').trim()
      if (title) titles.push({ title, reason: String(x.reason ?? '').trim() })
    }
  }
  const strArr = (v: unknown): string[] => Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : []
  const str = (v: unknown): string => String(v ?? '').trim()
  const payload: GeneratedPayload = {
    titles,
    book_title: str(r.book_title ?? r.bookTitle) || titles[0]?.title || '',
    alt_titles: strArr(r.alt_titles ?? r.altTitles),
    logline: str(r.logline),
    blurb: str(r.blurb),
    tags: strArr(r.tags),
    protagonist_name: str(r.protagonist_name ?? r.protagonistName),
    pitch: str(r.pitch),
    platform_fit: str(r.platform_fit ?? r.platformFit)
  }
  if (!payload.book_title && !payload.blurb && titles.length === 0) return null
  return payload
}

function buildGeneratePrompt(db: DatabaseSync, profile: PlatformProfile, m: NovelMaterial): string {
  const brief = buildPlatformBrief(db, profile)
  const tpl = getPromptTemplate(db, 'publish_blurb', PUBLISH_PROMPT_SEEDS.publish_blurb)
  return renderPromptTemplate(tpl, {
    title: m.title || '（未定书名）',
    genre: m.genre || '未定题材',
    sellingPoint: m.sellingPoint || '（暂无，请据梗概提炼）',
    summary: [m.summary, m.first30Promise ? `前30章承诺：${m.first30Promise}` : '', m.inspiration ? `灵感：${m.inspiration}` : ''].filter(Boolean).join('\n') || '（暂无梗概，请据书名与卖点合理起草）',
    platformRule: brief
  })
}

function fallbackPayload(m: NovelMaterial, profile: PlatformProfile): GeneratedPayload {
  const title = m.title || '未命名作品'
  const genre = m.genre || '通用'
  const selling = m.sellingPoint || `围绕${genre}展开的长篇故事`
  const logline = Array.from(selling).slice(0, 40).join('')
  const pad = '围绕主角的目标与阻碍展开长篇连载，后续持续揭示核心悬念与人物成长。'
  let blurb = [m.summary, m.sellingPoint ? `看点：${m.sellingPoint}` : '', m.first30Promise ? `前30章：${m.first30Promise}` : ''].filter(Boolean).join(' ')
  if (!blurb) blurb = `《${title}》是一部${genre}题材长篇：${selling}。${pad}`
  if (profile.key !== 'generic' && charLen(blurb) < profile.blurbMin.value) blurb = `${blurb} ${pad}`
  blurb = Array.from(blurb).slice(0, profile.blurbMax.value).join('')
  const tagPool = [genre, '长篇', '连载'].flatMap((t) => t.split(/[+＋、,，\s]+/)).filter(Boolean)
  const tags = [...new Set(tagPool)].slice(0, profile.maxTags.value).map((t) => Array.from(t).slice(0, profile.tagMaxLen.value).join(''))
  return {
    titles: [{ title, reason: '沿用当前书名' }],
    book_title: Array.from(title).slice(0, profile.titleMaxLen.value).join(''),
    alt_titles: [],
    logline,
    blurb,
    tags,
    protagonist_name: m.protagonistName,
    pitch: Array.from(logline).slice(0, 80).join(''),
    platform_fit: `按${profile.name}参考规则生成的规则草稿（规则为参考值，发布前请按平台后台核对）`
  }
}

export async function generatePublishKit(
  db: DatabaseSync, novelId: number, platformOverride?: string
): Promise<{ kit: PublishKitData; generated: { source: 'ai' | 'rule'; degraded: boolean; message: string; fields: string[] } }> {
  if (platformOverride !== undefined && !isValidProfileKey(platformOverride)) throw err('未知平台：可选 generic/fanqie/qidian/jinjiang/zhihu')
  const m = readNovelMaterial(db, novelId)
  const savedKey = publishPlatformKey(db, novelId)
  const targetKey: PlatformKey = platformOverride && isValidProfileKey(platformOverride) ? platformOverride : savedKey
  const profile = getPlatformProfile(targetKey)
  let payload: GeneratedPayload | null = null
  let source: 'ai' | 'rule' = 'ai'
  let degraded = false
  let message = 'AI 已生成发布资料建议（状态：建议；请逐项核对后采纳为已确认）'
  try {
    payload = await callLlmJson<GeneratedPayload>(
      db, 'extraction',
      { novelId, messages: [{ role: 'user', content: buildGeneratePrompt(db, profile, m) }], maxTokens: 2048 },
      normalizeGenerated, 'publish-kit'
    )
  } catch (e) {
    degraded = true
    source = 'rule'
    payload = fallbackPayload(m, profile)
    message = `AI 生成不可用（${e instanceof Error ? e.message.slice(0, 120) : '未知错误'}），已返回规则草稿（状态：建议）`
  }
  const saved: string[] = []
  db.exec('BEGIN')
  try {
    if (platformOverride !== undefined) upsertField(db, novelId, 'platform', targetKey, 'confirmed', 'author')
    else {
      const p = db.prepare("SELECT value FROM publish_field WHERE novel_id = ? AND key = 'platform'").get(novelId) as { value?: string } | undefined
      if (!p?.value) upsertField(db, novelId, 'platform', targetKey, 'suggested', 'rule')
    }
    const entries: Array<[string, string]> = [
      ['book_title', payload.book_title], ['alt_titles', payload.alt_titles.join('\n')], ['logline', payload.logline],
      ['blurb', payload.blurb], ['tags', payload.tags.join('，')], ['protagonist_name', payload.protagonist_name],
      ['pitch', payload.pitch], ['platform_fit', payload.platform_fit]
    ]
    for (const [key, value] of entries) {
      const v = value.trim()
      if (!v) continue
      upsertField(db, novelId, key, v, 'suggested', source)
      saved.push(key)
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  return { kit: getPublishKit(db, novelId), generated: { source, degraded, message, fields: saved } }
}

export function getPublishChapters(db: DatabaseSync, novelId: number, chapterIds?: number[]): CheckChapterInput[] {
  const rows = db.prepare(
    `SELECT id, title, content FROM chapter
     WHERE novel_id = ? AND content != '' AND status IN ('written', 'reviewed', 'done')
     ORDER BY id`
  ).all(novelId) as Array<{ id: number; title: string; content: string }>
  const allowed = chapterIds && chapterIds.length > 0 ? new Set(chapterIds) : null
  return rows.filter((r) => !allowed || allowed.has(r.id)).map((r) => ({ id: r.id, title: r.title, content: r.content }))
}

export function publishFieldsForCheck(db: DatabaseSync, novelId: number): Record<string, string> {
  const fields = publishFieldsMap(db, novelId)
  if (!(fields.book_title ?? '').trim()) {
    const novel = db.prepare('SELECT title FROM novel WHERE id = ?').get(novelId) as { title?: string } | undefined
    fields.book_title = String(novel?.title ?? '')
  }
  return fields
}

export function runPublishCheck(
  db: DatabaseSync, novelId: number, opts: { platform?: string; chapterIds?: number[] } = {}
): PublishCheckOutput & { ok: true; platform: PlatformKey; platformName: string; ruleNotice: string; ruleGrade: 'reference' } {
  if (opts.platform !== undefined && !isValidProfileKey(opts.platform)) throw err('未知平台：可选 generic/fanqie/qidian/jinjiang/zhihu')
  if (!db.prepare('SELECT id FROM novel WHERE id = ?').get(novelId)) throw err('novel not found', 404)
  const profile = getPlatformProfile(opts.platform ?? publishPlatformKey(db, novelId))
  const fields = publishFieldsForCheck(db, novelId)
  fields.platform = profile.key
  const chapters = getPublishChapters(db, novelId, opts.chapterIds)
  const out = formatCheck({ profile, fields, chapters })
  return { ok: true, platform: profile.key, platformName: profile.name, ruleNotice: PLATFORM_RULE_NOTICE, ruleGrade: 'reference', ...out }
}
