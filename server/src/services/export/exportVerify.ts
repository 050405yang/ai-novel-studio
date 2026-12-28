// 战役十 C6-1（暂存，待集成）：导出产物回读校验（纯逻辑 + 依赖注入，零新依赖、零 DB、零路由、零模型）
// 机制参考：novel-creation-and-quality-analysis scripts/package_for_market.py:84-158（打包→verify→解包再审计三段式）
// 与 w3c/epubcheck 的严重度排序 + 同根因 SUPPRESSED 去重（仅借结构，未复制代码/文案）。
// 产物形态按基线 9c78c95:server/src/routes/export.ts:149-198（DOCX）、:200-232（EPUB）实测对齐。

export type ExportFormat = 'epub' | 'docx' | 'txt' | 'md'
export type VerifySeverity = 'FATAL' | 'ERROR' | 'WARNING'

export interface ZipEntry {
  name: string
  data: Buffer | string
  stored?: boolean
}

export type UnzipFn = (buf: Buffer | Uint8Array) => Promise<ZipEntry[]>

export interface VerifyIssue {
  id: string
  code: string
  severity: VerifySeverity
  message: string
  suppressed?: number
  detail?: string
}

export interface VerifyCounts {
  fatal: number
  error: number
  warning: number
}

export interface VerifyChecked {
  entries: number
  chaptersExpected?: number
  chaptersFound?: number
  headingsFound?: number
  titleFound?: boolean
}

export interface VerifyResult {
  ok: boolean
  format: ExportFormat
  counts: VerifyCounts
  issues: VerifyIssue[]
  checked: VerifyChecked
}

export interface VerifyExpected {
  chapterCount: number
  title?: string
  /** 文本导出可选：章节标题清单（用于 txt 标题行计数与 md 章节对齐） */
  chapterTitles?: string[]
}

export interface VerifyDeps {
  unzip?: UnzipFn
}

const SEV_RANK: Record<VerifySeverity, number> = { FATAL: 2, ERROR: 1, WARNING: 0 }

const EPUB_MIMETYPE = 'application/epub+zip'
const DOCX_HEADING_SIZE = '28'
const DOCX_PLACEHOLDER = '（未命名章节）'
const DOCX_REQUIRED = ['[Content_Types].xml', '_rels/.rels', 'word/document.xml']

interface IssueCollector {
  issues: VerifyIssue[]
  byCode: Map<string, VerifyIssue>
}

function makeCollector(): IssueCollector {
  return { issues: [], byCode: new Map() }
}

function push(
  c: IssueCollector,
  code: string,
  severity: VerifySeverity,
  message: string,
  opts: { merge?: boolean; detail?: string } = {}
): void {
  const prev = c.byCode.get(code)
  if (prev && opts.merge) {
    prev.suppressed = (prev.suppressed ?? 0) + 1
    return
  }
  if (prev) return
  const issue: VerifyIssue = { id: code, code, severity, message }
  if (opts.detail !== undefined) issue.detail = opts.detail
  c.issues.push(issue)
  c.byCode.set(code, issue)
}

function finish(
  format: ExportFormat,
  c: IssueCollector,
  checked: VerifyChecked
): VerifyResult {
  const issues = [...c.issues].sort((a, b) => {
    const d = SEV_RANK[b.severity] - SEV_RANK[a.severity]
    return d !== 0 ? d : a.code < b.code ? -1 : a.code > b.code ? 1 : 0
  })
  const counts: VerifyCounts = { fatal: 0, error: 0, warning: 0 }
  for (const i of issues) {
    if (i.severity === 'FATAL') counts.fatal += 1
    else if (i.severity === 'ERROR') counts.error += 1
    else counts.warning += 1
  }
  return { ok: counts.fatal === 0 && counts.error === 0, format, counts, issues, checked }
}

function normName(name: unknown): string {
  return String(name ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
}

/** 校验入口共用的条目归一化：忽略目录条目（以 / 结尾且无内容），同名后出现者不覆盖先出现者 */
function normalizeEntries(entries: unknown): Map<string, ZipEntry> {
  const out = new Map<string, ZipEntry>()
  if (!Array.isArray(entries)) return out
  for (const raw of entries) {
    if (!raw || typeof raw !== 'object') continue
    const e = raw as ZipEntry
    const name = normName(e.name)
    if (!name) continue
    if (name.endsWith('/') && (e.data === undefined || e.data === null || e.data === '')) continue
    if (out.has(name)) continue
    out.set(name, { name, data: e.data, stored: e.stored })
  }
  return out
}

function dataAsText(entry: ZipEntry | undefined): string {
  if (!entry) return ''
  const d = entry.data
  if (typeof d === 'string') return d
  if (d && typeof d === 'object' && typeof (d as Buffer).toString === 'function') {
    return (d as Buffer).toString('utf8')
  }
  return String(d ?? '')
}

function normPath(p: string): string {
  const out: string[] = []
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') out.pop()
    else out.push(seg)
  }
  return out.join('/')
}

function resolveHref(opfPath: string, href: string): string {
  let h = String(href ?? '').trim()
  const hash = h.indexOf('#')
  if (hash >= 0) h = h.slice(0, hash)
  if (!h) return ''
  if (/^[a-z][a-z0-9+.-]*:/i.test(h)) return ''
  try {
    h = decodeURIComponent(h)
  } catch {
    /* 保留原样 */
  }
  if (h.startsWith('/')) return normPath(h)
  const dir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : ''
  return normPath(dir + h)
}

interface Attrs {
  [k: string]: string
}

function parseAttrs(attrText: string): Attrs {
  const out: Attrs = {}
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = re.exec(attrText))) {
    out[m[1].toLowerCase()] = m[2] !== undefined ? m[2] : m[3]
  }
  return out
}

/** 容错抽取某类标签（允许命名空间前缀、单双引号、自闭合、属性换行、大小写） */
function tags(xml: string, tag: string): Array<{ attrs: Attrs; selfClosing: boolean }> {
  const out: Array<{ attrs: Attrs; selfClosing: boolean }> = []
  const re = new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?${tag}\\b((?:"[^"]*"|'[^']*'|[^>"'])*?)(/?)>`, 'gi')
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) {
    out.push({ attrs: parseAttrs(m[1] ?? ''), selfClosing: m[2] === '/' })
  }
  return out
}

function firstTag(xml: string, tag: string): Attrs | null {
  const list = tags(xml, tag)
  return list.length ? list[0].attrs : null
}

function decodeXml(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** 轻量 XML 良构检查：容忍声明/注释/CDATA/DOCTYPE，标签栈不匹配或未闭合即视为畸形 */
export function checkXmlWellFormed(xml: unknown): { ok: boolean; reason: string } {
  const s = typeof xml === 'string' ? xml : ''
  if (!s.trim()) return { ok: false, reason: '空内容' }
  const stack: string[] = []
  let i = 0
  let rootSeen = 0
  const n = s.length
  while (i < n) {
    const lt = s.indexOf('<', i)
    if (lt < 0) break
    if (lt > i) {
      const text = s.slice(i, lt)
      if (stack.length === 0 && text.trim()) return { ok: false, reason: '根元素之外存在文本' }
      if (text.includes('&') && !/&(?:[A-Za-z_][\w.-]*|#\d+|#x[0-9a-fA-F]+);/.test(text)) {
        return { ok: false, reason: '文本中存在未转义的 &' }
      }
    }
    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4)
      if (end < 0) return { ok: false, reason: '注释未闭合' }
      i = end + 3
      continue
    }
    if (s.startsWith('<![CDATA[', lt)) {
      const end = s.indexOf(']]>', lt + 9)
      if (end < 0) return { ok: false, reason: 'CDATA 未闭合' }
      i = end + 3
      continue
    }
    if (s.startsWith('<?', lt)) {
      const end = s.indexOf('?>', lt + 2)
      if (end < 0) return { ok: false, reason: '处理指令未闭合' }
      i = end + 2
      continue
    }
    if (s.startsWith('<!', lt)) {
      const end = s.indexOf('>', lt + 2)
      if (end < 0) return { ok: false, reason: '声明未闭合' }
      i = end + 1
      continue
    }
    const gt = s.indexOf('>', lt + 1)
    if (gt < 0) return { ok: false, reason: '标签未闭合' }
    const body = s.slice(lt + 1, gt).trim()
    if (!body) return { ok: false, reason: '空标签 <>' }
    if (body.startsWith('/')) {
      const name = body.slice(1).trim()
      const top = stack.pop()
      if (top !== name) return { ok: false, reason: `闭合标签 </${name}> 与 <${top ?? '无'}> 不匹配` }
    } else {
      const selfClosing = body.endsWith('/')
      const raw = selfClosing ? body.slice(0, -1).trim() : body
      const m = /^([A-Za-z_][\w:.-]*)/.exec(raw)
      if (!m) return { ok: false, reason: '非法标签名' }
      if (stack.length === 0) rootSeen += 1
      if (!selfClosing) stack.push(m[1])
    }
    i = gt + 1
  }
  if (stack.length) return { ok: false, reason: `标签 <${stack[stack.length - 1]}> 未闭合` }
  if (rootSeen !== 1) return { ok: false, reason: `根元素数量为 ${rootSeen}（应为 1）` }
  return { ok: true, reason: '' }
}

// ───────────────────────── EPUB ─────────────────────────

export function verifyEpubEntries(entries: ZipEntry[], expected: VerifyExpected): VerifyResult {
  const c = makeCollector()
  const map = normalizeEntries(entries)
  const checked: VerifyChecked = {
    entries: map.size,
    chaptersExpected: expected && Number.isFinite(expected.chapterCount) ? expected.chapterCount : undefined
  }

  if (map.size === 0) {
    push(c, 'EPUB_ZIP_EMPTY', 'FATAL', 'EPUB 产物为空：未读取到任何 zip 条目')
    return finish('epub', c, checked)
  }

  // 1) mimetype：必须根层、内容严格一致、建议未压缩
  const mimeEntry = map.get('mimetype')
  const nestedMime = [...map.keys()].find((k) => k !== 'mimetype' && k.endsWith('/mimetype'))
  if (!mimeEntry) {
    push(
      c,
      'EPUB_MIMETYPE_MISSING',
      'FATAL',
      nestedMime ? `mimetype 不在根层（发现 ${nestedMime}）` : '缺少根层 mimetype 条目',
      nestedMime ? { detail: `nested=${nestedMime}` } : {}
    )
  } else {
    const raw = typeof mimeEntry.data === 'string' ? mimeEntry.data : dataAsText(mimeEntry)
    if (raw !== EPUB_MIMETYPE) {
      push(c, 'EPUB_MIMETYPE_CONTENT', 'FATAL', `mimetype 内容应为 ${EPUB_MIMETYPE}`, { detail: `actual=${JSON.stringify(raw.slice(0, 64))}` })
    }
    if (mimeEntry.stored === false) {
      push(c, 'EPUB_MIMETYPE_COMPRESSED', 'WARNING', 'mimetype 条目被压缩（EPUB 规范建议 stored 未压缩）')
    }
  }

  // 2) container.xml → rootfile → OPF
  const container = map.get('META-INF/container.xml')
  let opfPath = ''
  if (!container) {
    push(c, 'EPUB_CONTAINER_XML_MISSING', 'FATAL', '缺少 META-INF/container.xml')
  } else {
    const xml = dataAsText(container)
    const wf = checkXmlWellFormed(xml)
    if (!wf.ok) {
      push(c, 'EPUB_CONTAINER_XML_INVALID', 'FATAL', `container.xml 解析失败：${wf.reason}`)
    } else {
      const rf = firstTag(xml, 'rootfile')
      const fullPath = rf ? rf['full-path'] ?? '' : ''
      if (!fullPath) {
        push(c, 'EPUB_CONTAINER_XML_INVALID', 'FATAL', 'container.xml 缺少 rootfile full-path')
      } else {
        opfPath = normPath(fullPath.trim())
      }
    }
  }

  if (!opfPath) return finish('epub', c, checked)

  const opfEntry = map.get(opfPath)
  if (!opfEntry) {
    push(c, 'EPUB_OPF_MISSING', 'FATAL', `OPF 文件不存在：${opfPath}`, { detail: `opf=${opfPath}` })
    return finish('epub', c, checked)
  }
  const opfXml = dataAsText(opfEntry)
  const opfWf = checkXmlWellFormed(opfXml)
  if (!opfWf.ok) {
    push(c, 'EPUB_OPF_INVALID', 'FATAL', `OPF 解析失败：${opfWf.reason}`, { detail: `opf=${opfPath}` })
    return finish('epub', c, checked)
  }

  // manifest
  const manifestItems = tags(opfXml, 'item').map((t) => ({
    id: (t.attrs.id ?? '').trim(),
    href: (t.attrs.href ?? '').trim(),
    properties: (t.attrs.properties ?? '').toLowerCase()
  }))
  if (manifestItems.length === 0) {
    push(c, 'EPUB_OPF_INVALID', 'FATAL', 'OPF 缺少 manifest 项', { detail: `opf=${opfPath}` })
    return finish('epub', c, checked)
  }
  const manifestIds = new Set<string>()
  const missingFiles: string[] = []
  for (const it of manifestItems) {
    if (it.id) manifestIds.add(it.id)
    if (!it.href) continue
    const target = resolveHref(opfPath, it.href)
    if (!target) continue
    if (!map.has(target)) missingFiles.push(target)
  }
  if (missingFiles.length) {
    const uniq = [...new Set(missingFiles)].sort()
    push(
      c,
      'EPUB_MANIFEST_FILE_MISSING',
      'ERROR',
      `OPF manifest 引用的文件缺失 ${uniq.length} 个：${uniq.slice(0, 3).join('、')}${uniq.length > 3 ? ' 等' : ''}`,
      { merge: true, detail: `missing=${uniq.join(',')}` }
    )
    const issue = c.byCode.get('EPUB_MANIFEST_FILE_MISSING')
    if (issue) issue.suppressed = uniq.length - 1
  }

  // spine
  const itemRefs = tags(opfXml, 'itemref').map((t) => (t.attrs.idref ?? '').trim())
  if (itemRefs.length === 0) {
    push(c, 'EPUB_SPINE_MISSING', 'ERROR', 'OPF 缺少 spine itemref')
  }
  const navIds = new Set(manifestItems.filter((it) => it.properties.split(/\s+/).includes('nav')).map((it) => it.id))
  const unresolved = [...new Set(itemRefs.filter((id) => id && !manifestIds.has(id)))].sort()
  if (unresolved.length) {
    push(
      c,
      'EPUB_SPINE_IDREF_MISSING',
      'ERROR',
      `spine 引用了 manifest 中不存在的 idref ${unresolved.length} 个：${unresolved.slice(0, 3).join('、')}${unresolved.length > 3 ? ' 等' : ''}`,
      { merge: true, detail: `idrefs=${unresolved.join(',')}` }
    )
    const issue = c.byCode.get('EPUB_SPINE_IDREF_MISSING')
    if (issue) issue.suppressed = unresolved.length - 1
  }

  // 实测 epub-gen-memory 1.1.2 会在 spine 首部额外插入导航页（manifest item properties="nav"），
  // 因此章节数只统计「非 nav」的 itemref，避免把 toc 页算成章节。
  const contentRefs = itemRefs.filter((id) => !navIds.has(id))
  checked.chaptersFound = contentRefs.length
  if (checked.chaptersExpected !== undefined && contentRefs.length !== checked.chaptersExpected) {
    push(
      c,
      'EPUB_SPINE_COUNT_MISMATCH',
      'ERROR',
      `spine 章节项数量与期望不一致：实际 ${contentRefs.length} / 期望 ${checked.chaptersExpected}`,
      { detail: `actual=${contentRefs.length};expected=${checked.chaptersExpected};itemrefs=${itemRefs.length}` }
    )
  }

  return finish('epub', c, checked)
}

// ───────────────────────── DOCX ─────────────────────────

function isHeadingParagraph(p: string): boolean {
  const bold = /<(?:[A-Za-z_][\w.-]*:)?b(?:\s[^>]*)?(?:\/>|>\s*<\/(?:[A-Za-z_][\w.-]*:)?b>)/i.test(p)
  const size = new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?sz\\b[^>]*\\bw:val\\s*=\\s*["']${DOCX_HEADING_SIZE}["']`, 'i').test(p)
  return bold && size
}

function paragraphTexts(p: string): string[] {
  const out: string[] = []
  const re = /<(?:[A-Za-z_][\w.-]*:)?t\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?t>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(p))) out.push(decodeXml(m[1]))
  return out
}

export function verifyDocxEntries(entries: ZipEntry[], expected: VerifyExpected): VerifyResult {
  const c = makeCollector()
  const map = normalizeEntries(entries)
  const checked: VerifyChecked = {
    entries: map.size,
    chaptersExpected: expected && Number.isFinite(expected.chapterCount) ? expected.chapterCount : undefined
  }

  if (map.size === 0) {
    push(c, 'DOCX_ZIP_EMPTY', 'FATAL', 'DOCX 产物为空：未读取到任何 zip 条目')
    return finish('docx', c, checked)
  }

  const missing = DOCX_REQUIRED.filter((n) => !map.has(n))
  if (missing.includes('[Content_Types].xml')) {
    push(c, 'DOCX_CONTENT_TYPES_MISSING', 'FATAL', '缺少 [Content_Types].xml')
  }
  if (missing.includes('_rels/.rels')) {
    push(c, 'DOCX_RELS_MISSING', 'ERROR', '缺少 _rels/.rels')
  }
  if (missing.includes('word/document.xml')) {
    push(c, 'DOCX_DOCUMENT_MISSING', 'FATAL', '缺少 word/document.xml')
    return finish('docx', c, checked)
  }

  const docXml = dataAsText(map.get('word/document.xml'))
  const wf = checkXmlWellFormed(docXml)
  if (!wf.ok) {
    push(c, 'DOCX_XML_INVALID', 'FATAL', `word/document.xml 解析失败：${wf.reason}`)
    return finish('docx', c, checked)
  }

  const paragraphs = docXml.match(/<(?:[A-Za-z_][\w.-]*:)?p\b[^>]*>[\s\S]*?<\/(?:[A-Za-z_][\w.-]*:)?p>/gi) ?? []
  const headingParas = paragraphs.filter(isHeadingParagraph)
  const headingTexts = headingParas.map((p) => paragraphTexts(p).join(''))
  checked.headingsFound = headingParas.length

  const allTexts = paragraphTexts(docXml)
  if (allTexts.length === 0) {
    push(c, 'DOCX_BODY_EMPTY', 'ERROR', 'word/document.xml 中没有任何 <w:t> 文本')
  }

  const expectedHeadings = checked.chaptersExpected !== undefined ? 1 + checked.chaptersExpected : undefined
  if (expectedHeadings !== undefined && headingParas.length !== expectedHeadings) {
    push(
      c,
      'DOCX_HEADING_COUNT_MISMATCH',
      'ERROR',
      `标题段数量与期望不一致：实际 ${headingParas.length} / 期望 ${expectedHeadings}（书名 1 + 章节 ${checked.chaptersExpected}）`,
      { detail: `actual=${headingParas.length};expected=${expectedHeadings}` }
    )
  }

  const wantTitle = expected && typeof expected.title === 'string' ? expected.title.trim() : ''
  if (wantTitle && allTexts.length > 0) {
    const found = allTexts.some((t) => t === wantTitle || t.includes(wantTitle))
    checked.titleFound = found
    if (!found) {
      push(c, 'DOCX_TITLE_MISSING', 'WARNING', `书名「${wantTitle}」未出现在文档文本中`, { detail: `title=${wantTitle}` })
    }
  } else if (wantTitle) {
    checked.titleFound = false
  }

  const placeholders = headingTexts.filter((t) => t.trim() === DOCX_PLACEHOLDER).length
  if (placeholders > 0) {
    push(
      c,
      'DOCX_HEADING_PLACEHOLDER',
      'WARNING',
      `有 ${placeholders} 个章节标题为空（回退为「${DOCX_PLACEHOLDER}」）`,
      { merge: true, detail: `count=${placeholders}` }
    )
    const issue = c.byCode.get('DOCX_HEADING_PLACEHOLDER')
    if (issue) issue.suppressed = placeholders - 1
  }

  return finish('docx', c, checked)
}

// ───────────────────────── TXT / MD ─────────────────────────

/** 文本导出回读校验（UTF-8 可解码 / 标题行计数 / txt BOM / md 以 # 开头） */
export function verifyTextExport(
  format: 'txt' | 'md',
  buffer: Buffer | Uint8Array | string | null | undefined,
  expected: VerifyExpected
): VerifyResult {
  const c = makeCollector()
  const checked: VerifyChecked = {
    entries: 0,
    chaptersExpected: expected && Number.isFinite(expected.chapterCount) ? expected.chapterCount : undefined
  }
  if (!buffer || (typeof buffer !== 'string' && (buffer as { length?: number }).length === 0)) {
    push(c, 'TEXT_EMPTY', 'FATAL', '文本导出产物为空')
    return finish(format, c, checked)
  }
  let text: string
  if (typeof buffer === 'string') {
    text = buffer
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer as Uint8Array)
    } catch {
      push(c, 'TEXT_ENCODING_INVALID', 'FATAL', '文本导出产物不是合法的 UTF-8 编码')
      return finish(format, c, checked)
    }
  }
  checked.entries = 1
  const title = expected && typeof expected.title === 'string' ? expected.title.trim() : ''
  const titles = Array.isArray(expected?.chapterTitles)
    ? expected.chapterTitles.map((t) => String(t ?? '').trim()).filter((t) => t.length > 0)
    : []

  if (format === 'txt') {
    if (!text.startsWith('\uFEFF')) {
      push(c, 'TXT_BOM_MISSING', 'WARNING', 'TXT 导出缺少 UTF-8 BOM（Windows 记事本可能按 GBK 误读中文）')
    }
    const body = text.replace(/^\uFEFF/, '')
    const lines = body.split(/\r?\n/)
    if (title) {
      const first = (lines[0] ?? '').trim()
      const found = first === title
      checked.titleFound = found
      if (!found) push(c, 'TEXT_TITLE_MISSING', 'WARNING', `TXT 首行书名与期望不一致：「${first.slice(0, 40)}」`, { detail: `title=${title}` })
    }
    if (titles.length > 0) {
      const titleSet = new Set(titles)
      const found = lines.filter((l) => titleSet.has(l.trim())).length
      checked.headingsFound = found
      checked.chaptersFound = found
      if (found !== titles.length) {
        push(c, 'TEXT_HEADING_COUNT_MISMATCH', 'ERROR', `TXT 章节标题行数量不一致：实际 ${found} / 期望 ${titles.length}`, { detail: `actual=${found};expected=${titles.length}` })
      }
    }
  } else {
    if (!text.startsWith('# ')) {
      push(c, 'MD_HEADING_START_MISSING', 'WARNING', 'Markdown 导出未以「# 」一级标题开头')
    }
    const lines = text.split(/\r?\n/)
    const first = (lines[0] ?? '').trim()
    if (title) {
      const found = first === `# ${title}`
      checked.titleFound = found
      if (!found) push(c, 'TEXT_TITLE_MISSING', 'WARNING', `Markdown 一级标题与期望书名不一致：「${first.slice(0, 40)}」`, { detail: `title=${title}` })
    }
    const chapterHeadings = lines.filter((l) => /^##\s+/.test(l.trim())).length
    checked.headingsFound = chapterHeadings
    checked.chaptersFound = chapterHeadings
    const expectedCount = checked.chaptersExpected
    if (expectedCount !== undefined && chapterHeadings !== expectedCount) {
      push(c, 'TEXT_HEADING_COUNT_MISMATCH', 'ERROR', `Markdown 章节标题数量不一致：实际 ${chapterHeadings} / 期望 ${expectedCount}`, { detail: `actual=${chapterHeadings};expected=${expectedCount}` })
    }
  }

  return finish(format, c, checked)
}

// ───────────────────────── Buffer 入口 ─────────────────────────

export async function verifyExportBuffer(
  format: ExportFormat,
  buffer: Buffer | Uint8Array | null | undefined,
  expected: VerifyExpected,
  deps: VerifyDeps = {}
): Promise<VerifyResult> {
  const empty: VerifyChecked = {
    entries: 0,
    chaptersExpected: expected && Number.isFinite(expected.chapterCount) ? expected.chapterCount : undefined
  }
  const fmt: ExportFormat = format === 'docx' ? 'docx' : format === 'epub' ? 'epub' : format
  if (format !== 'epub' && format !== 'docx') {
    const c = makeCollector()
    push(c, 'EXPORT_FORMAT_UNSUPPORTED', 'FATAL', `不支持的导出格式：${String(format)}`)
    return finish(fmt, c, empty)
  }
  const c = makeCollector()
  if (!buffer || (buffer as { length?: number }).length === 0) {
    push(c, 'EXPORT_UNZIP_FAILED', 'FATAL', '导出产物为空，无法解包')
    return finish(fmt, c, empty)
  }
  if (typeof deps.unzip !== 'function') {
    push(c, 'EXPORT_UNZIP_UNAVAILABLE', 'FATAL', '未提供解包函数（deps.unzip）')
    return finish(fmt, c, empty)
  }
  let entries: ZipEntry[]
  try {
    entries = await deps.unzip(buffer)
  } catch (err) {
    push(c, 'EXPORT_UNZIP_FAILED', 'FATAL', `解包失败：${err instanceof Error ? err.message : String(err)}`)
    return finish(fmt, c, empty)
  }
  if (!Array.isArray(entries)) {
    push(c, 'EXPORT_UNZIP_FAILED', 'FATAL', '解包函数未返回条目数组')
    return finish(fmt, c, empty)
  }
  return fmt === 'epub' ? verifyEpubEntries(entries, expected) : verifyDocxEntries(entries, expected)
}

// ───────────────────────── JSZip 适配器（可选，零静态 import） ─────────────────────────

interface JSZipFileLike {
  dir?: boolean
  async(type: string): Promise<Buffer | string>
  _data?: { compression?: { magic?: string } }
}

interface JSZipLike {
  files: Record<string, JSZipFileLike>
}

/**
 * 适配器：把已加载的 jszip 模块（或调用方可注入的等价实现）包装成 UnzipFn。
 * 解包方式与基线 9c78c95:server/src/routes/export.ts:151-153,203-205 一致（CJS 动态 import 可能多包一层 default）。
 */
export function createJsZipUnzip(jszipMod: unknown): UnzipFn {
  let mod: unknown = jszipMod
  while (mod && typeof mod !== 'function' && (mod as { default?: unknown }).default !== undefined) {
    mod = (mod as { default: unknown }).default
  }
  const ctor = mod as { loadAsync?: (b: Buffer | Uint8Array) => Promise<JSZipLike> }
  return async (buf: Buffer | Uint8Array): Promise<ZipEntry[]> => {
    if (!ctor || typeof ctor.loadAsync !== 'function') throw new Error('jszip 未正确加载')
    const zip = await ctor.loadAsync(buf)
    const out: ZipEntry[] = []
    for (const [name, f] of Object.entries(zip.files ?? {})) {
      if (!f || f.dir || name.endsWith('/')) continue
      const data = Buffer.from((await f.async('nodebuffer')) as Buffer)
      const magic = f._data?.compression?.magic
      const method = typeof magic === 'string' && magic.length >= 2 ? magic.charCodeAt(0) : -1
      out.push({ name, data, stored: method === 0 })
    }
    return out
  }
}
