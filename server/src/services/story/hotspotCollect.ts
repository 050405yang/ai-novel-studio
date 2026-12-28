/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * story/hotspotCollect.ts —— 热点库联网采集（固定白名单端点；只取卡片级摘要；不写盘，落库归路由）。
 *
 * 红线：只访问 HOTSPOT_SOURCES 固定端点（不接受调用方 URL）；响应非 JSON/失败给 code + 人话不抛；
 * 合并按标题去重，存量在前 id 稳定；fetchImpl 可注入（测试不发网络）。
 */
import {
  normalizeHotspots, isHotspotDate, HOTSPOT_TITLE_MAX, HOTSPOT_SOURCE_MAX, HOTSPOT_URL_MAX, HOTSPOT_CATEGORIES,
  type HotspotCard,
} from './hotspot'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36'
const NOTE_MAX = 300
const TAG_MAX = 24
const TAG_MAX_COUNT = 12
const TIMEOUT_MS = 12000

interface SourceInfo { label: string; category: string; kind: 'hot' | 'query'; url: string }

export const HOTSPOT_SOURCES: Record<string, SourceInfo> = {
  baidu: { label: '百度热搜', category: 'society', kind: 'hot', url: 'https://top.baidu.com/api/board?platform=wise&tab=realtime' },
  toutiao: { label: '头条热榜', category: 'society', kind: 'hot', url: 'https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc' },
  zhihu: { label: '知乎热榜', category: 'society', kind: 'hot', url: 'https://api.zhihu.com/topstory/hot-lists/total?limit=30' },
  bilibili: { label: 'B站热搜', category: 'meme', kind: 'hot', url: 'https://s.search.bilibili.com/main/hotword?limit=30' },
  tieba: { label: '贴吧热议', category: 'society', kind: 'hot', url: 'https://tieba.baidu.com/hottopic/browse/topicList' },
  baike: { label: '百度百科', category: 'history', kind: 'query', url: 'https://baike.baidu.com/api/openapi/BaikeLemmaCardApi?scope=103&format=json&appid=379020&bk_length=600&bk_key=' },
  meme: { label: 'cnmeme热梗', category: 'meme', kind: 'query', url: 'https://cnmeme.wiki/api/v1/public/memes?limit=10&q=' }
}

const oneLine = (v: unknown, max = NOTE_MAX): string => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const httpUrl = (v: unknown): string => {
  const s = String(v ?? '').replace(/&amp;/g, '&').trim()
  return /^https?:\/\/\S+$/i.test(s) && s.length <= HOTSPOT_URL_MAX ? s : ''
}
const list = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? (v as Array<Record<string, unknown>>) : [])

export interface HotspotSeed { title: string; url: string; note: string; tags: string[] }

export function parseBaiduHot(json: any): Array<{ title?: unknown; url?: unknown; note?: string }> {
  return list(json?.data?.cards?.[0]?.content?.[0]?.content).map((it) => ({
    title: it?.word, url: it?.url,
    note: [it?.desc, it?.hotScore ? `热度 ${it.hotScore}` : ''].filter(Boolean).join(' · ')
  }))
}

export function parseToutiaoHot(json: any): Array<{ title?: unknown; url?: unknown; note?: string }> {
  return list(json?.data).map((it) => ({
    title: it?.Title,
    url: httpUrl(it?.Url) || (it?.ClusterIdStr ? `https://www.toutiao.com/trending/${String(it.ClusterIdStr)}/` : ''),
    note: [it?.Label, it?.HotValue ? `热度 ${String(it.HotValue)}` : ''].filter(Boolean).join(' · ')
  }))
}

export function parseZhihuHot(json: any): Array<{ title?: unknown; url?: unknown; note?: string }> {
  return list(json?.data).map((it) => ({
    title: (it?.target as any)?.title,
    url: String((it?.target as any)?.url ?? '').replace(/^https?:\/\/api\.zhihu\.com\/questions\/(\d+)/, 'https://www.zhihu.com/question/$1'),
    note: [it?.detail_text, (it?.target as any)?.excerpt].filter(Boolean).join(' · ')
  }))
}

export function parseBilibiliHot(json: any): Array<{ title?: unknown; url?: unknown; note?: string }> {
  return list(json?.list).map((it) => {
    const kw = oneLine(it?.show_name || it?.keyword, 60)
    return { title: kw, url: kw ? `https://search.bilibili.com/all?keyword=${encodeURIComponent(kw)}` : '', note: it?.heat_score ? `热度 ${String(it.heat_score)}` : '' }
  })
}

export function parseTiebaHot(json: any): Array<{ title?: unknown; url?: unknown; note?: string }> {
  return list(json?.data?.bang_topic?.topic_list).map((it) => ({
    title: it?.topic_name, url: it?.topic_url,
    note: [it?.abstract || it?.topic_desc, it?.discuss_num ? `讨论 ${String(it.discuss_num)}` : ''].filter(Boolean).join(' · ')
  }))
}

export function parseBaike(json: any): Array<{ title?: unknown; url?: unknown; note?: string }> {
  const title = oneLine(json?.title, HOTSPOT_TITLE_MAX)
  if (!title) return []
  return [{ title, url: json?.url || json?.wapUrl, note: [json?.desc, json?.abstract].filter(Boolean).join(' · ') }]
}

export function parseMeme(json: any): Array<{ title?: unknown; url?: unknown; note?: unknown; tags?: unknown }> {
  return list(json?.items).map((it) => ({
    title: it?.title, url: (it?.source_video as any)?.bvid ? `https://www.bilibili.com/video/${String((it.source_video as any).bvid)}` : '',
    note: it?.summary, tags: Array.isArray(it?.tags) ? (it.tags as unknown[]).slice(0, 4) : []
  }))
}

type ParsedSeed = { title?: unknown; url?: unknown; note?: unknown; tags?: unknown }

// 各来源只调用固定解析器，外部参数不能选择对象方法。
function parseSource(source: string, json: unknown): ParsedSeed[] {
  switch (source) {
    case 'baidu': return parseBaiduHot(json)
    case 'toutiao': return parseToutiaoHot(json)
    case 'zhihu': return parseZhihuHot(json)
    case 'bilibili': return parseBilibiliHot(json)
    case 'tieba': return parseTiebaHot(json)
    case 'baike': return parseBaike(json)
    case 'meme': return parseMeme(json)
    default: return []
  }
}

function sourceInfo(source: string): SourceInfo | undefined {
  return Object.hasOwn(HOTSPOT_SOURCES, source) ? HOTSPOT_SOURCES[source] : undefined
}

/** 白名单端点的最终 URL（keyword 源拼 encodeURIComponent）。 */
export function sourceUrl(source: string, keyword = ''): string {
  const info = sourceInfo(source)
  if (!info) return ''
  return info.kind === 'query' ? info.url + encodeURIComponent(String(keyword ?? '').trim()) : info.url
}

export interface FetchSeedsResult {
  ok: boolean
  code: string
  seeds: HotspotSeed[]
  report: string
}

type FetchLike = (url: string, init?: RequestInit) => Promise<{ ok: boolean; status?: number; json: () => Promise<unknown> }>

export async function fetchHotspotSeeds(opts: { source: string; keyword?: string; limit?: number; fetchImpl?: FetchLike }): Promise<FetchSeedsResult> {
  const { source, keyword = '', limit = 20 } = opts
  const info = sourceInfo(source)
  if (!info) return { ok: false, code: 'HOTSPOT_SOURCE_UNKNOWN', seeds: [], report: `未知采集源「${oneLine(source, 40)}」；可用 ${Object.keys(HOTSPOT_SOURCES).join(' / ')}。` }
  const kw = oneLine(keyword, 60)
  if (info.kind === 'query' && !kw) return { ok: false, code: 'HOTSPOT_KEYWORD_REQUIRED', seeds: [], report: `采集源「${info.label}」需要 keyword（检索关键词）。` }
  const asked = Number(limit)
  const n = Math.min(30, Math.max(1, Number.isFinite(asked) && asked > 0 ? Math.floor(asked) : 20))
  const doFetch: FetchLike = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : (fetch as unknown as FetchLike)
  let res
  try {
    res = await doFetch(sourceUrl(source, kw), { redirect: 'error', headers: { 'User-Agent': UA, Accept: 'application/json,text/plain,*/*' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (error) {
    return { ok: false, code: 'HOTSPOT_FETCH_FAILED', seeds: [], report: `联网采集失败（${info.label}）：${oneLine((error as Error)?.message ?? error, 160)}` }
  }
  if (!res || !res.ok) return { ok: false, code: 'HOTSPOT_FETCH_FAILED', seeds: [], report: `联网采集失败（${info.label}）：HTTP ${res?.status ?? '无响应'}` }
  let json: unknown
  try { json = await res.json() } catch { return { ok: false, code: 'HOTSPOT_FETCH_INVALID', seeds: [], report: `联网采集失败（${info.label}）：响应不是 JSON` } }
  const seeds = parseSource(source, json).map((s) => ({
    title: oneLine(s.title, HOTSPOT_TITLE_MAX),
    url: httpUrl(s.url),
    note: oneLine(s.note, NOTE_MAX),
    tags: Array.isArray(s.tags) ? (s.tags as unknown[]).map((t) => String(t)) : []
  })).filter((s) => s.title).slice(0, n)
  return { ok: true, code: '', seeds, report: `已从「${info.label}」取到 ${seeds.length} 条${kw ? `（关键词：${kw}）` : ''}。` }
}

export function localToday(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

export function seedsToCards(seeds: unknown, opts: { source: string; keyword?: string; date?: string; category?: string } = { source: '' }): Array<Record<string, unknown>> {
  const info = sourceInfo(opts.source)
  if (!info) return []
  const cat = HOTSPOT_CATEGORIES.includes(opts.category ?? '') ? String(opts.category) : info.category
  const day = isHotspotDate(opts.date) ? opts.date : localToday()
  const srcName = oneLine(info.kind === 'query' ? `${info.label}·${opts.keyword ?? ''}` : info.label, HOTSPOT_SOURCE_MAX)
  return list(seeds as unknown).map((s) => ({
    title: oneLine(s.title, HOTSPOT_TITLE_MAX),
    source: srcName,
    date: day,
    category: cat,
    url: httpUrl(s.url),
    tags: [info.label, ...(Array.isArray(s.tags) ? s.tags : [])].map((t) => oneLine(t, TAG_MAX)).filter(Boolean).slice(0, TAG_MAX_COUNT),
    note: oneLine(s.note ?? '', NOTE_MAX)
  })).filter((c) => c.title && c.source && c.date)
}

const cardKey = (c: { title?: unknown } | undefined): string => String(c?.title ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

/** 合并去重：按标题（小写、压空白）去重，存量在前；新卡由 normalizeHotspots 续号。 */
export function mergeHotspots(existing: unknown, incoming: unknown): { cards: HotspotCard[]; added: number; skipped: number } {
  const base = normalizeHotspots(existing)
  const seen = new Set(base.map(cardKey))
  const inc = normalizeHotspots(incoming)
  const fresh: HotspotCard[] = []
  for (const card of inc) {
    const k = cardKey(card)
    if (!k || seen.has(k)) continue
    seen.add(k)
    fresh.push(card)
  }
  return { cards: normalizeHotspots([...base, ...fresh]), added: fresh.length, skipped: inc.length - fresh.length }
}

export interface CollectResult {
  ok: boolean
  code: string
  source: string
  label?: string
  cards: HotspotCard[]
  added: number
  skipped: number
  fetched: number
  report: string
}

export async function collectHotspots(opts: {
  source: string; keyword?: string; limit?: number; category?: string; date?: string; existing?: unknown; fetchImpl?: FetchLike
}): Promise<CollectResult> {
  const source = String(opts.source ?? '')
  const before = normalizeHotspots(opts.existing)
  const fetched = await fetchHotspotSeeds({ source, keyword: opts.keyword, limit: opts.limit, fetchImpl: opts.fetchImpl })
  if (!fetched.ok) {
    return { ok: false, code: fetched.code, source, cards: before, added: 0, skipped: 0, fetched: 0, report: `${fetched.report} 热点库未改动。` }
  }
  const info = HOTSPOT_SOURCES[source]
  const merged = mergeHotspots(before, seedsToCards(fetched.seeds, { source, keyword: opts.keyword, category: opts.category, date: opts.date }))
  return {
    ok: true,
    code: '',
    source,
    label: info.label,
    fetched: fetched.seeds.length,
    cards: merged.cards,
    added: merged.added,
    skipped: merged.skipped,
    report: `${fetched.report}${merged.added === 0 && merged.skipped > 0 ? '全部与库内重复，未新增' : `新增 ${merged.added} 条、跳过重复 ${merged.skipped} 条`}（库内共 ${merged.cards.length} 条）。只存卡片摘要，不写正文。`
  }
}
