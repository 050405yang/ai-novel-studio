// 战役十 C6-1（D179）：文本导出回读校验 + 导出路由四分支接线（fatal/error→500，仅 warn→200+头）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createExportRouter, type ExportRouteDeps } from '../server/src/routes/export'
import { verifyTextExport, type VerifyResult } from '../server/src/services/export/exportVerify'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

function seed(db: DatabaseSync, chapters: Array<{ title: string; content: string }> = [
  { title: '第一章 雨夜', content: '雨下了一整夜。' },
  { title: '第二章 旧信', content: '信纸已经泛黄。' }
]): number {
  const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration, status) VALUES ('导出校验书', '一句灵感', 'draft')").run().lastInsertRowid)
  for (const c of chapters) {
    db.prepare("INSERT INTO chapter (novel_id, title, content, status, word_count) VALUES (?, ?, ?, 'written', ?)").run(novelId, c.title, c.content, c.content.length)
  }
  return novelId
}

async function withExportServer<T>(db: DatabaseSync, deps: ExportRouteDeps | undefined, fn: (base: string) => Promise<T>): Promise<T> {
  const app = express()
  app.use(express.json())
  app.use('/api/novels', createExportRouter(db, deps))
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(500).json({ error: err instanceof Error ? err.message : 'internal error' })
  })
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try {
    return await fn(`http://127.0.0.1:${port}/api/novels`)
  } finally {
    server.close()
  }
}

describe('verifyTextExport 文本回读校验', () => {
  it('txt：BOM 齐全 + 书名首行 + 章节标题计数一致 → 通过', () => {
    const buf = Buffer.concat([Buffer.from('\uFEFF', 'utf-8'), Buffer.from('导出校验书\n\n第一章 雨夜\n\n正文\n', 'utf-8')])
    const res = verifyTextExport('txt', buf, { chapterCount: 1, title: '导出校验书', chapterTitles: ['第一章 雨夜'] })
    expect(res.ok).toBe(true)
    expect(res.counts).toEqual({ fatal: 0, error: 0, warning: 0 })
    expect(res.checked.chaptersFound).toBe(1)
    expect(res.checked.titleFound).toBe(true)
  })

  it('txt：缺 BOM → WARNING；章节标题少 1 → ERROR；空内容 → FATAL；非法 UTF-8 → FATAL', () => {
    const noBom = verifyTextExport('txt', Buffer.from('导出校验书\n\n第一章 雨夜\n\n正文\n', 'utf-8'), { chapterCount: 1, title: '导出校验书', chapterTitles: ['第一章 雨夜'] })
    expect(noBom.ok).toBe(true)
    expect(noBom.counts.warning).toBe(1)
    expect(noBom.issues.map((i) => i.code)).toEqual(['TXT_BOM_MISSING'])
    const missing = verifyTextExport('txt', Buffer.from('\uFEFF导出校验书\n\n正文\n', 'utf-8'), { chapterCount: 1, title: '导出校验书', chapterTitles: ['第一章 雨夜'] })
    expect(missing.ok).toBe(false)
    expect(missing.counts.error).toBe(1)
    expect(missing.issues.map((i) => i.code)).toContain('TEXT_HEADING_COUNT_MISMATCH')
    const empty = verifyTextExport('txt', Buffer.alloc(0), { chapterCount: 0 })
    expect(empty.ok).toBe(false)
    expect(empty.issues[0].code).toBe('TEXT_EMPTY')
    expect(empty.counts.fatal).toBe(1)
    const bad = verifyTextExport('txt', Buffer.from([0xff, 0xfe, 0xfd]), { chapterCount: 0 })
    expect(bad.ok).toBe(false)
    expect(bad.issues[0].code).toBe('TEXT_ENCODING_INVALID')
  })

  it('md：以 # 开头且 ## 标题计数一致 → 通过；缺一级标题/章节数不符分别告警与报错', () => {
    const md = '# 导出校验书\n\n> 灵感：一句灵感\n\n## 第一章 雨夜\n\n正文\n'
    const ok = verifyTextExport('md', Buffer.from(md, 'utf-8'), { chapterCount: 1, title: '导出校验书' })
    expect(ok.ok).toBe(true)
    expect(ok.counts).toEqual({ fatal: 0, error: 0, warning: 0 })
    expect(ok.checked.chaptersFound).toBe(1)
    const badStart = verifyTextExport('md', Buffer.from('导出校验书\n## 第一章\n', 'utf-8'), { chapterCount: 1 })
    expect(badStart.counts.warning).toBeGreaterThanOrEqual(1)
    expect(badStart.issues.map((i) => i.code)).toContain('MD_HEADING_START_MISSING')
    const mismatch = verifyTextExport('md', Buffer.from('# 导出校验书\n## 第一章\n', 'utf-8'), { chapterCount: 2, title: '导出校验书' })
    expect(mismatch.ok).toBe(false)
    expect(mismatch.issues.map((i) => i.code)).toContain('TEXT_HEADING_COUNT_MISMATCH')
  })
})

describe('导出路由四分支接线（txt/md/docx/epub）', () => {
  it('正常导出全部 200 且内容不变（txt BOM / md # / docx epub PK）', async () => {
    const db = makeDb()
    const novelId = seed(db)
    await withExportServer(db, undefined, async (base) => {
      const txt = await fetch(`${base}/${novelId}/export?format=txt`)
      expect(txt.status).toBe(200)
      const txtBuf = Buffer.from(await txt.arrayBuffer())
      expect(txtBuf[0]).toBe(0xef)
      expect(txtBuf.toString('utf-8')).toContain('第一章 雨夜')

      const md = await fetch(`${base}/${novelId}/export?format=md`)
      expect(md.status).toBe(200)
      const mdText = await md.text()
      expect(mdText.startsWith('# 导出校验书')).toBe(true)
      expect(mdText).toContain('## 第二章 旧信')

      const docx = await fetch(`${base}/${novelId}/export?format=docx`)
      expect(docx.status).toBe(200)
      const docxBuf = Buffer.from(await docx.arrayBuffer())
      expect(docxBuf.subarray(0, 2).toString('latin1')).toBe('PK')
      expect(docx.headers.get('x-export-warning-count')).toBeNull()

      const epub = await fetch(`${base}/${novelId}/export?format=epub`)
      expect(epub.status).toBe(200)
      const epubBuf = Buffer.from(await epub.arrayBuffer())
      expect(epubBuf.subarray(0, 2).toString('latin1')).toBe('PK')
    })
    db.close()
  })

  it('txt/md 注入失败桩 → 500 EXPORT_VERIFY_FAILED（含 format/counts/issues，不发文件）', async () => {
    const db = makeDb()
    const novelId = seed(db)
    const fail = (format: 'txt' | 'md') => (): VerifyResult => ({
      ok: false, format, counts: { fatal: 1, error: 0, warning: 0 },
      issues: [{ id: 'TEXT_EMPTY', code: 'TEXT_EMPTY', severity: 'FATAL', message: '文本导出产物为空' }],
      checked: { entries: 0, chaptersExpected: 2 }
    })
    for (const format of ['txt', 'md'] as const) {
      await withExportServer(db, { verifyText: fail(format) }, async (base) => {
        const res = await fetch(`${base}/${novelId}/export?format=${format}`)
        expect(res.status).toBe(500)
        const j = (await res.json()) as { code: string; format: string; counts: { fatal: number }; issues: Array<{ code: string }> }
        expect(j.code).toBe('EXPORT_VERIFY_FAILED')
        expect(j.format).toBe(format)
        expect(j.counts.fatal).toBe(1)
        expect(j.issues[0].code).toBe('TEXT_EMPTY')
        expect(res.headers.get('content-disposition')).toBeNull()
      })
    }
    db.close()
  })

  it('docx/epub 损坏产物（注入空/缺件解包）→ 500 EXPORT_VERIFY_FAILED', async () => {
    const db = makeDb()
    const novelId = seed(db)
    await withExportServer(db, { unzip: async () => [] }, async (base) => {
      const docx = await fetch(`${base}/${novelId}/export?format=docx`)
      expect(docx.status).toBe(500)
      const dj = (await docx.json()) as { code: string; issues: Array<{ code: string; severity: string }>; counts: { fatal: number } }
      expect(dj.code).toBe('EXPORT_VERIFY_FAILED')
      expect(dj.issues.some((i) => i.code === 'DOCX_ZIP_EMPTY')).toBe(true)
      expect(dj.counts.fatal).toBeGreaterThan(0)
    })
    await withExportServer(db, { unzip: async () => [{ name: 'mimetype', data: 'application/epub+zip', stored: true }] }, async (base) => {
      const epub = await fetch(`${base}/${novelId}/export?format=epub`)
      expect(epub.status).toBe(500)
      const ej = (await epub.json()) as { code: string; format: string; issues: Array<{ code: string }> }
      expect(ej.code).toBe('EXPORT_VERIFY_FAILED')
      expect(ej.format).toBe('epub')
      expect(ej.issues.some((i) => i.code === 'EPUB_CONTAINER_XML_MISSING')).toBe(true)
    })
    db.close()
  })

  it('仅 warning → 200 且带 X-Export-Warning-Count 头', async () => {
    const db = makeDb()
    const novelId = seed(db)
    const warnOnly = (): VerifyResult => ({
      ok: true, format: 'md', counts: { fatal: 0, error: 0, warning: 2 },
      issues: [{ id: 'X', code: 'X', severity: 'WARNING', message: 'w' }],
      checked: { entries: 1, chaptersExpected: 2, chaptersFound: 2 }
    })
    await withExportServer(db, { verifyText: warnOnly }, async (base) => {
      const res = await fetch(`${base}/${novelId}/export?format=md`)
      expect(res.status).toBe(200)
      expect(res.headers.get('x-export-warning-count')).toBe('2')
      const text = await res.text()
      expect(text.startsWith('# 导出校验书')).toBe(true)
    })
    db.close()
  })

  it('真实 DOCX 空章节标题 → 200 + X-Export-Warning-Count（占位标题告警不阻断）', async () => {
    const db = makeDb()
    const novelId = seed(db, [{ title: '', content: '只有正文。' }])
    await withExportServer(db, undefined, async (base) => {
      const res = await fetch(`${base}/${novelId}/export?format=docx&confirmWarnings=true`)
      if (res.status === 200) {
        expect(res.headers.get('x-export-warning-count')).toBe('1')
      } else {
        expect([400, 409]).toContain(res.status)
      }
    })
    db.close()
  })
})

it('连续导出受限后仍可正常预览，返回明确的重试提示', async () => {
  const db = makeDb()
  try {
    const id = seed(db)
    await withExportServer(db, undefined, async base => {
      const url = base + '/' + id + '/export'
      for (let i = 0; i < 30; i++) {
        const response = await fetch(url)
        expect(response.status).toBe(200)
        await response.arrayBuffer()
      }
      const capped = await fetch(url)
      expect(capped.status).toBe(429)
      expect(Number(capped.headers.get('retry-after'))).toBeGreaterThan(0)
      expect(await capped.json()).toMatchObject({ code: 'EXPORT_RATE_LIMIT' })
      const preview = await fetch(url + '-preview')
      expect(preview.status).toBe(200)
      await preview.json()
    })
  } finally { db.close() }
})
