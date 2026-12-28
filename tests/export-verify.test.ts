// 战役十 C6-1（暂存，待集成）：导出回读校验 exportVerify 测试（vitest 风格）
import { describe, expect, it } from 'vitest'
import {
  checkXmlWellFormed,
  createJsZipUnzip,
  verifyDocxEntries,
  verifyEpubEntries,
  verifyExportBuffer,
  type ZipEntry
} from '../server/src/services/export/exportVerify'

function makeOpf(opts: { items?: string; itemRefs?: string; extra?: string } = {}): string {
  const items =
    opts.items ??
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml" />
     <item id="toc" href="toc.xhtml" media-type="application/xhtml+xml" properties="nav" />
     <item id="css" href="style.css" media-type="text/css" />
     <item id="content_0_item_0" href="0_.xhtml" media-type="application/xhtml+xml" />
     <item id="content_1_item_1" href="1_.xhtml" media-type="application/xhtml+xml" />`
  const refs = opts.itemRefs ?? `<itemref idref="toc" /><itemref idref="content_0_item_0"/><itemref idref="content_1_item_1"/>`
  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="BookId">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>探针之书</dc:title></metadata>
  <manifest>${items}</manifest>
  <spine toc="ncx">${refs}</spine>
  ${opts.extra ?? ''}
</package>`
}

const CONTAINER = `<?xml version="1.0" encoding="UTF-8" ?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`

function makeEpub(over: { drop?: string[]; replace?: Record<string, string>; extra?: ZipEntry[] } = {}): ZipEntry[] {
  const base: ZipEntry[] = [
    { name: 'mimetype', data: 'application/epub+zip', stored: true },
    { name: 'OEBPS/', data: '', stored: true },
    { name: 'OEBPS/style.css', data: 'body{font-family:sans-serif}', stored: false },
    { name: 'OEBPS/0_.xhtml', data: '<html><body><p>一</p></body></html>', stored: false },
    { name: 'OEBPS/1_.xhtml', data: '<html><body><p>二</p></body></html>', stored: false },
    { name: 'META-INF/container.xml', data: CONTAINER, stored: false },
    { name: 'OEBPS/content.opf', data: makeOpf(), stored: false },
    { name: 'OEBPS/toc.ncx', data: '<ncx/>', stored: false },
    { name: 'OEBPS/toc.xhtml', data: '<html><body><nav/></body></html>', stored: false }
  ]
  const drop = new Set(over.drop ?? [])
  const replaced = (over.replace ?? {})
  const out = base
    .filter((e) => !drop.has(e.name))
    .map((e) => (Object.prototype.hasOwnProperty.call(replaced, e.name) ? { ...e, data: replaced[e.name] } : e))
  return [...out, ...(over.extra ?? [])]
}

const EXPECTED = { chapterCount: 2, title: '探针之书' }

function para(text: string, heading = false): string {
  const pPr = heading
    ? '<w:pPr><w:spacing w:before="240" w:after="120"/><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:pPr>'
    : '<w:pPr><w:spacing w:line="360" w:lineRule="auto"/><w:jc w:val="both"/></w:pPr>'
  const rPr = heading ? '<w:rPr><w:b/><w:sz w:val="28"/></w:rPr>' : ''
  return `<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
}

function makeDocXml(opts: { title?: string; chapters?: Array<{ title: string; lines: string[] }>; bodyOverride?: string } = {}): string {
  if (opts.bodyOverride !== undefined) {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${opts.bodyOverride}</w:body></w:document>`
  }
  const title = opts.title ?? '探针之书'
  const chapters = opts.chapters ?? [
    { title: '第一章 雨夜', lines: ['雨下了一整夜。', '他推开门。'] },
    { title: '第二章 旧信', lines: ['信纸已经泛黄。'] }
  ]
  const parts: string[] = [para(title, true)]
  for (const c of chapters) {
    parts.push(para(c.title, true))
    for (const l of c.lines) parts.push(para(l))
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>${parts.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body>
</w:document>`
}

function makeDocx(over: { drop?: string[]; docXml?: string } = {}): ZipEntry[] {
  const base: ZipEntry[] = [
    { name: '[Content_Types].xml', data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>' },
    { name: '_rels/.rels', data: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>' },
    { name: 'word/', data: '' },
    { name: 'word/document.xml', data: over.docXml ?? makeDocXml() }
  ]
  const drop = new Set(over.drop ?? [])
  return base.filter((e) => !drop.has(e.name))
}

const codes = (res: { issues: Array<{ code: string }> }): string[] => res.issues.map((i) => i.code)

describe('EPUB 回读校验', () => {
  it('正常 EPUB（含导航页 toc）全部通过', () => {
    const res = verifyEpubEntries(makeEpub(), EXPECTED)
    expect(res.ok).toBe(true)
    expect(res.format).toBe('epub')
    expect(res.counts.fatal).toBe(0)
    expect(res.counts.error).toBe(0)
    expect(res.counts.warning).toBe(0)
    expect(res.issues).toHaveLength(0)
    expect(res.checked.chaptersExpected).toBe(2)
    expect(res.checked.chaptersFound).toBe(2)
    expect(res.checked.entries).toBe(8)
  })

  it('缺 mimetype → FATAL；mimetype 在子目录 → FATAL 且 detail 指向嵌套项', () => {
    const missing = verifyEpubEntries(makeEpub({ drop: ['mimetype'] }), EXPECTED)
    expect(missing.ok).toBe(false)
    expect(missing.counts.fatal).toBe(1)
    expect(codes(missing)).toEqual(['EPUB_MIMETYPE_MISSING'])
    const nested = verifyEpubEntries(
      makeEpub({ drop: ['mimetype'], extra: [{ name: 'OEBPS/mimetype', data: 'application/epub+zip', stored: true }] }),
      EXPECTED
    )
    expect(codes(nested)).toEqual(['EPUB_MIMETYPE_MISSING'])
    expect(nested.issues[0].detail).toBe('nested=OEBPS/mimetype')
  })

  it('mimetype 内容错 → FATAL EPUB_MIMETYPE_CONTENT', () => {
    const res = verifyEpubEntries(makeEpub({ replace: { mimetype: 'application/zip' } }), EXPECTED)
    expect(codes(res)).toEqual(['EPUB_MIMETYPE_CONTENT'])
    expect(res.counts.fatal).toBe(1)
  })

  it('mimetype 被压缩 → 只给 WARNING，不判 FATAL', () => {
    const entries = makeEpub().map((e) => (e.name === 'mimetype' ? { ...e, stored: false } : e))
    const res = verifyEpubEntries(entries, EXPECTED)
    expect(res.ok).toBe(true)
    expect(res.counts.warning).toBe(1)
    expect(codes(res)).toEqual(['EPUB_MIMETYPE_COMPRESSED'])
  })

  it('缺 container.xml → FATAL；container 畸形 → FATAL', () => {
    const missing = verifyEpubEntries(makeEpub({ drop: ['META-INF/container.xml'] }), EXPECTED)
    expect(codes(missing)).toEqual(['EPUB_CONTAINER_XML_MISSING'])
    expect(missing.counts.fatal).toBe(1)
    const broken = verifyEpubEntries(
      makeEpub({ replace: { 'META-INF/container.xml': '<container><rootfiles></container>' } }),
      EXPECTED
    )
    expect(codes(broken)).toEqual(['EPUB_CONTAINER_XML_INVALID'])
  })

  it('container rootfile 指向不存在的 OPF → FATAL', () => {
    const c = CONTAINER.replace('OEBPS/content.opf', 'OEBPS/missing.opf')
    const res = verifyEpubEntries(makeEpub({ replace: { 'META-INF/container.xml': c } }), EXPECTED)
    expect(codes(res)).toEqual(['EPUB_OPF_MISSING'])
    expect(res.counts.fatal).toBe(1)
  })

  it('OPF manifest 缺 1 个文件 → 1 条 ERROR（suppressed=0）', () => {
    const res = verifyEpubEntries(makeEpub({ drop: ['OEBPS/style.css'] }), EXPECTED)
    const issue = res.issues.find((i) => i.code === 'EPUB_MANIFEST_FILE_MISSING')
    expect(issue).toBeDefined()
    expect(issue?.severity).toBe('ERROR')
    expect(issue?.suppressed).toBe(0)
    expect(res.issues.filter((i) => i.code === 'EPUB_MANIFEST_FILE_MISSING')).toHaveLength(1)
  })

  it('manifest 缺多个文件 → 合并为 1 条 ERROR 带 suppressed 计数', () => {
    const res = verifyEpubEntries(makeEpub({ drop: ['OEBPS/style.css', 'OEBPS/0_.xhtml', 'OEBPS/1_.xhtml'] }), EXPECTED)
    const issue = res.issues.find((i) => i.code === 'EPUB_MANIFEST_FILE_MISSING')
    expect(issue).toBeDefined()
    expect(issue?.suppressed).toBe(2)
    expect(issue?.message).toContain('3 个')
    expect(res.issues.filter((i) => i.code === 'EPUB_MANIFEST_FILE_MISSING')).toHaveLength(1)
  })

  it('spine idref 不在 manifest → 同根因合并为 1 条 ERROR', () => {
    const opf = makeOpf({
      itemRefs:
        '<itemref idref="toc" /><itemref idref="ghost_a" /><itemref idref="ghost_b" /><itemref idref="content_0_item_0"/>'
    })
    const res = verifyEpubEntries(makeEpub({ replace: { 'OEBPS/content.opf': opf } }), EXPECTED)
    const issue = res.issues.find((i) => i.code === 'EPUB_SPINE_IDREF_MISSING')
    expect(issue).toBeDefined()
    expect(issue?.suppressed).toBe(1)
    expect(res.issues.filter((i) => i.code === 'EPUB_SPINE_IDREF_MISSING')).toHaveLength(1)
  })

  it('spine 章节数与期望不一致 → ERROR 且 detail 写实际/期望', () => {
    const res = verifyEpubEntries(makeEpub(), { chapterCount: 3 })
    const issue = res.issues.find((i) => i.code === 'EPUB_SPINE_COUNT_MISMATCH')
    expect(issue).toBeDefined()
    expect(issue?.severity).toBe('ERROR')
    expect(issue?.detail).toContain('actual=2')
    expect(issue?.detail).toContain('expected=3')
    expect(res.ok).toBe(false)
  })

  it('OPF XML 畸形 → FATAL', () => {
    const res = verifyEpubEntries(
      makeEpub({ replace: { 'OEBPS/content.opf': '<package><manifest><item id="a"></package>' } }),
      EXPECTED
    )
    expect(codes(res)).toEqual(['EPUB_OPF_INVALID'])
    expect(res.counts.fatal).toBe(1)
  })

  it('属性单引号、命名空间前缀、自闭合与换行均容错解析', () => {
    const opf = `<?xml version='1.0'?>
<opf:package xmlns:opf='http://www.idpf.org/2007/opf' version='3.0'>
  <opf:manifest>
    <opf:item id='ncx' href='toc.ncx' media-type='application/x-dtbncx+xml'/>
    <opf:item id='toc'
              href='toc.xhtml'
              media-type='application/xhtml+xml'
              properties='svg nav' />
    <opf:item id='c0' href='0_.xhtml' media-type='application/xhtml+xml'></opf:item>
    <opf:item id='c1' href='1_.xhtml' media-type='application/xhtml+xml' />
  </opf:manifest>
  <opf:spine toc='ncx'><opf:itemref idref='toc'/><opf:itemref idref='c0' /><opf:itemref idref='c1'/></opf:spine>
</opf:package>`
    const entries: ZipEntry[] = [
      { name: 'mimetype', data: 'application/epub+zip', stored: true },
      { name: 'META-INF/container.xml', data: CONTAINER, stored: false },
      { name: 'OEBPS/content.opf', data: opf, stored: false },
      { name: 'OEBPS/toc.ncx', data: '<ncx/>', stored: false },
      { name: 'OEBPS/toc.xhtml', data: '<html/>', stored: false },
      { name: 'OEBPS/0_.xhtml', data: '<html/>', stored: false },
      { name: 'OEBPS/1_.xhtml', data: '<html/>', stored: false }
    ]
    const res = verifyEpubEntries(entries, { chapterCount: 2 })
    expect(res.ok).toBe(true)
    expect(res.checked.chaptersFound).toBe(2)
  })

  it('空条目数组 → FATAL', () => {
    const res = verifyEpubEntries([], EXPECTED)
    expect(codes(res)).toEqual(['EPUB_ZIP_EMPTY'])
    expect(res.ok).toBe(false)
  })
})

describe('DOCX 回读校验', () => {
  it('正常 DOCX 全部通过，标题段 = 1 + 章节数', () => {
    const res = verifyDocxEntries(makeDocx(), EXPECTED)
    expect(res.ok).toBe(true)
    expect(res.format).toBe('docx')
    expect(res.counts).toEqual({ fatal: 0, error: 0, warning: 0 })
    expect(res.checked.headingsFound).toBe(3)
    expect(res.checked.titleFound).toBe(true)
  })

  it('缺 [Content_Types].xml → FATAL；缺 _rels/.rels → ERROR；缺 word/document.xml → FATAL', () => {
    const a = verifyDocxEntries(makeDocx({ drop: ['[Content_Types].xml'] }), EXPECTED)
    expect(codes(a)).toEqual(['DOCX_CONTENT_TYPES_MISSING'])
    expect(a.counts.fatal).toBe(1)
    const b = verifyDocxEntries(makeDocx({ drop: ['_rels/.rels'] }), EXPECTED)
    expect(codes(b)).toEqual(['DOCX_RELS_MISSING'])
    expect(b.counts.error).toBe(1)
    expect(b.ok).toBe(false)
    const c = verifyDocxEntries(makeDocx({ drop: ['word/document.xml'] }), EXPECTED)
    expect(codes(c)).toEqual(['DOCX_DOCUMENT_MISSING'])
    expect(c.counts.fatal).toBe(1)
  })

  it('标题段少 1 → ERROR；多 1 → ERROR，detail 写实际/期望', () => {
    const fewer = verifyDocxEntries(
      makeDocx({ docXml: makeDocXml({ chapters: [{ title: '第一章', lines: ['一'] }] }) }),
      EXPECTED
    )
    const f1 = fewer.issues.find((i) => i.code === 'DOCX_HEADING_COUNT_MISMATCH')
    expect(f1).toBeDefined()
    expect(f1?.detail).toBe('actual=2;expected=3')
    const more = verifyDocxEntries(
      makeDocx({
        docXml: makeDocXml({
          chapters: [
            { title: '第一章', lines: ['一'] },
            { title: '第二章', lines: ['二'] },
            { title: '第三章', lines: ['三'] }
          ]
        })
      }),
      EXPECTED
    )
    const f2 = more.issues.find((i) => i.code === 'DOCX_HEADING_COUNT_MISMATCH')
    expect(f2).toBeDefined()
    expect(f2?.detail).toBe('actual=4;expected=3')
  })

  it('document.xml 无任何正文文本 → ERROR BODY_EMPTY', () => {
    const res = verifyDocxEntries(makeDocx({ docXml: makeDocXml({ bodyOverride: '' }) }), { chapterCount: 0 })
    expect(codes(res)).toContain('DOCX_BODY_EMPTY')
    expect(res.ok).toBe(false)
  })

  it('document.xml 畸形 → FATAL DOCX_XML_INVALID', () => {
    const res = verifyDocxEntries(makeDocx({ docXml: '<w:document><w:body><w:p></w:document>' }), EXPECTED)
    expect(codes(res)).toEqual(['DOCX_XML_INVALID'])
    expect(res.counts.fatal).toBe(1)
  })

  it('书名缺失 → WARNING；空章节标题 → WARNING 且同类合并 suppressed', () => {
    const noTitle = verifyDocxEntries(
      makeDocx({
        docXml: makeDocXml({
          title: '别的书名',
          chapters: [
            { title: '第一章', lines: ['一'] },
            { title: '第二章', lines: ['二'] }
          ]
        })
      }),
      EXPECTED
    )
    expect(codes(noTitle)).toEqual(['DOCX_TITLE_MISSING'])
    expect(noTitle.counts.warning).toBe(1)
    expect(noTitle.ok).toBe(true)
    expect(noTitle.checked.titleFound).toBe(false)
    const placeholders = verifyDocxEntries(
      makeDocx({
        docXml: makeDocXml({
          chapters: [
            { title: '（未命名章节）', lines: ['一'] },
            { title: '（未命名章节）', lines: ['二'] }
          ]
        })
      }),
      EXPECTED
    )
    const ph = placeholders.issues.find((i) => i.code === 'DOCX_HEADING_PLACEHOLDER')
    expect(ph).toBeDefined()
    expect(ph?.suppressed).toBe(1)
    expect(ph?.message).toContain('2 个')
  })
})

describe('verifyExportBuffer 与解包适配', () => {
  it('解包抛错不抛异常，返回 FATAL；非 zip 数据同理', async () => {
    const res = await verifyExportBuffer('epub', Buffer.from('not a zip at all'), EXPECTED, {
      unzip: async () => {
        throw new Error('Corrupted zip')
      }
    })
    expect(res.ok).toBe(false)
    expect(res.format).toBe('epub')
    expect(res.counts.fatal).toBe(1)
    expect(codes(res)).toEqual(['EXPORT_UNZIP_FAILED'])
    expect(res.issues[0].message).toContain('Corrupted zip')
    const empty = await verifyExportBuffer('docx', Buffer.alloc(0), EXPECTED, {
      unzip: async () => []
    })
    expect(codes(empty)).toEqual(['EXPORT_UNZIP_FAILED'])
  })

  it('合法 zip 数据 → 调 entries 校验；未提供 unzip → FATAL', async () => {
    const ok = await verifyExportBuffer('docx', Buffer.from('PK...'), EXPECTED, {
      unzip: async () => makeDocx()
    })
    expect(ok.ok).toBe(true)
    expect(ok.checked.headingsFound).toBe(3)
    const noUnzip = await verifyExportBuffer('epub', Buffer.from('PK...'), EXPECTED)
    expect(codes(noUnzip)).toEqual(['EXPORT_UNZIP_UNAVAILABLE'])
    expect(noUnzip.ok).toBe(false)
  })

  it('createJsZipUnzip 兼容双层 default，并按压缩方式标记 stored', async () => {
    const fakeFile = (content: string, magic: string) => ({
      dir: false,
      async: async () => Buffer.from(content, 'utf8'),
      _data: { compression: { magic } }
    })
    const inner = {
      loadAsync: async () => ({
        files: {
          'mimetype': fakeFile('application/epub+zip', '\u0000\u0000'),
          'OEBPS/': { dir: true, async: async () => Buffer.from('') },
          'OEBPS/content.opf': fakeFile('<package/>', '\u0008\u0000')
        }
      })
    }
    const unzip = createJsZipUnzip({ default: inner })
    const entries = await unzip(Buffer.from('PK...'))
    expect(entries).toHaveLength(2)
    const mime = entries.find((e) => e.name === 'mimetype')
    expect(mime?.stored).toBe(true)
    const opf = entries.find((e) => e.name === 'OEBPS/content.opf')
    expect(opf?.stored).toBe(false)
  })

  it('checkXmlWellFormed：合法/畸形/未转义 & 判定', () => {
    expect(checkXmlWellFormed('<a><b x="1"/></a>').ok).toBe(true)
    expect(checkXmlWellFormed('<a><b></a>').ok).toBe(false)
    expect(checkXmlWellFormed('<a>tom &amp; jerry</a>').ok).toBe(true)
    const bad = checkXmlWellFormed('<a>tom & jerry</a>')
    expect(bad.ok).toBe(false)
    expect(bad.reason).toContain('&')
  })
})

describe('确定性', () => {
  it('同一输入两次结果深相等；条目顺序不影响结论', () => {
    const entries = makeEpub({ drop: ['OEBPS/style.css', 'OEBPS/toc.ncx'] })
    const r1 = verifyEpubEntries(entries, EXPECTED)
    const r2 = verifyEpubEntries([...entries].reverse(), EXPECTED)
    expect(r1).toEqual(r2)
    expect(r1.issues).toHaveLength(1)
    expect(r1.issues[0].code).toBe('EPUB_MANIFEST_FILE_MISSING')
    expect(r1.issues[0].suppressed).toBe(1)
    const doc = makeDocx()
    const d1 = verifyDocxEntries(doc, EXPECTED)
    const d2 = verifyDocxEntries([...doc].reverse(), EXPECTED)
    expect(d1).toEqual(d2)
  })
})
