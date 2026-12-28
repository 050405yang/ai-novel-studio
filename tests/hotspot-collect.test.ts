// 热点联网采集（story/hotspot-collect）：解析器/白名单/注入 fetch/合并去重/路由校验
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createMaterialsRouter } from '../server/src/routes/materials'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import {
  HOTSPOT_SOURCES, sourceUrl, parseBaiduHot, parseZhihuHot, parseBilibiliHot, parseMeme,
  fetchHotspotSeeds, seedsToCards, mergeHotspots, collectHotspots,
} from '../server/src/services/story/hotspotCollect'

describe('story/hotspot-collect', () => {
  it('仅白名单来源可以发出请求并选择解析器', async () => {
    let requested = false
    const fetchImpl = async () => {
      requested = true
      return { ok: true, json: async () => ({}) }
    }
    for (const source of ['constructor', 'toString', '__proto__', 'unknown']) {
      expect(sourceUrl(source)).toBe('')
      expect(seedsToCards([{ title: '样本' }], { source })).toEqual([])
      expect((await fetchHotspotSeeds({ source, fetchImpl })).code).toBe('HOTSPOT_SOURCE_UNKNOWN')
    }
    expect(requested).toBe(false)
  })

  it('所有当前来源仅走对应的静态解析分支', async () => {
    const cases: Record<string, unknown> = {
      baidu: { data: { cards: [{ content: [{ content: [{ word: '样本' }] }] }] } },
      toutiao: { data: [{ Title: '样本' }] },
      zhihu: { data: [{ target: { title: '样本' } }] },
      bilibili: { list: [{ keyword: '样本' }] },
      tieba: { data: { bang_topic: { topic_list: [{ topic_name: '样本' }] } } },
      baike: { title: '样本', name: '样本' },
      meme: { items: [{ title: '样本' }] }
    }
    expect(Object.keys(cases).sort()).toEqual(Object.keys(HOTSPOT_SOURCES).sort())
    for (const [source, data] of Object.entries(cases)) {
      const result = await fetchHotspotSeeds({ source, keyword: '样本', fetchImpl: async () => ({ ok: true, json: async () => data }) })
      expect(result.seeds[0]?.title, source).toBe('样本')
    }
  })

  it('采集只连接预设地址，禁止跟随重定向', async () => {
    let target = ''
    let redirect: RequestRedirect | undefined
    await fetchHotspotSeeds({ source: 'baidu', fetchImpl: async (url, init) => {
      target = url
      redirect = init?.redirect
      return { ok: true, json: async () => ({}) }
    } })
    expect(target).toBe(HOTSPOT_SOURCES.baidu.url)
    expect(redirect).toBe('error')
  })

  it('sourceUrl 只认白名单；query 源需要 keyword；未知源返回空', () => {
    expect(sourceUrl('baidu')).toContain('top.baidu.com')
    expect(sourceUrl('baike', '李白')).toBe(`${HOTSPOT_SOURCES.baike.url}%E6%9D%8E%E7%99%BD`)
    expect(sourceUrl('unknown')).toBe('')
  })

  it('各源解析器：百度/知乎/B站/cnmeme 形状', () => {
    const baidu = parseBaiduHot({ data: { cards: [{ content: [{ content: [{ word: '热搜一', url: 'https://x/1', hotScore: 123, desc: '描述' }] }] }] } })
    expect(baidu[0].title).toBe('热搜一')
    expect(baidu[0].note).toContain('热度 123')

    const zhihu = parseZhihuHot({ data: [{ target: { title: '问题', url: 'https://api.zhihu.com/questions/123', excerpt: '摘要' }, detail_text: '热度 99' }] })
    expect(zhihu[0].url).toBe('https://www.zhihu.com/question/123')

    const bili = parseBilibiliHot({ list: [{ show_name: '热词', heat_score: 55 }] })
    expect(bili[0].url).toContain('search.bilibili.com')
    expect(bili[0].note).toContain('55')

    const meme = parseMeme({ items: [{ title: '梗', summary: '说明', tags: ['a', 'b'], source_video: { bvid: 'BV1xx' } }] })
    expect(meme[0].url).toContain('BV1xx')
  })

  it('collectHotspots：注入 fetch 不发网络；合并去重；query 源无 keyword 失败', async () => {
    const fakeJson = { data: { cards: [{ content: [{ content: [{ word: '新闻A', url: 'https://x/a' }, { word: '新闻B', url: 'https://x/b' }] }] }] } }
    const fetchImpl = async () => ({ ok: true, status: 200, json: async () => fakeJson })
    const r1 = await collectHotspots({ source: 'baidu', existing: [], fetchImpl })
    expect(r1.ok).toBe(true)
    expect(r1.added).toBe(2)
    expect(r1.cards.length).toBe(2)

    // 再次采集同数据 → 全部重复跳过
    const r2 = await collectHotspots({ source: 'baidu', existing: r1.cards, fetchImpl })
    expect(r2.added).toBe(0)
    expect(r2.skipped).toBe(2)

    const noKw = await fetchHotspotSeeds({ source: 'baike', keyword: '', fetchImpl })
    expect(noKw.ok).toBe(false)
    expect(noKw.code).toBe('HOTSPOT_KEYWORD_REQUIRED')

    const bad = await fetchHotspotSeeds({ source: 'nope' })
    expect(bad.code).toBe('HOTSPOT_SOURCE_UNKNOWN')

    const fail = await collectHotspots({ source: 'baidu', fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }) })
    expect(fail.ok).toBe(false)
    expect(fail.code).toBe('HOTSPOT_FETCH_FAILED')
  })

  it('seedsToCards 默认日期/分类；mergeHotspots 按标题去重', () => {
    const cards = seedsToCards([{ title: 'A', url: 'https://x/a', note: 'n', tags: ['t'] }], { source: 'baidu' })
    expect(cards[0].category).toBe('society')
    expect(cards[0].source).toBe('百度热搜')
    const merged = mergeHotspots([{ id: 'hs-1', title: 'A', source: 's', date: '2026-12-21', category: 'meme', url: '', tags: [], note: '' }], [
      { id: 'hs-2', title: 'a', source: 's', date: '2026-12-21', category: 'meme', url: '', tags: [], note: '' },
      { id: 'hs-3', title: 'B', source: 's', date: '2026-12-21', category: 'meme', url: '', tags: [], note: '' }
    ])
    expect(merged.added).toBe(1)
    expect(merged.skipped).toBe(1)
  })

  it('HTTP：未知采集源 400（不发网络）', async () => {
    const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
    applyMigrations(db)
    const app = express()
    app.use(express.json({ limit: '10mb' }))
    app.use('/api/materials', createMaterialsRouter(db))
    app.use(apiErrorMiddleware)
    const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
    const { port } = server.address() as { port: number }
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/materials/hotspots/collect`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: 'nope' })
      })
      expect(r.status).toBe(400)
      const b = (await r.json()) as any
      expect(b.code).toBe('HOTSPOT_SOURCE_UNKNOWN')
    } finally {
      server.close()
    }
    db.close()
  })
})
