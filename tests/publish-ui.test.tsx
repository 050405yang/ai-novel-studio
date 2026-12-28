// @vitest-environment jsdom
// 战役五（D174）：发布资料面板（选平台/生成/编辑保存/采纳/检查/一键修复）与导出预览检查阻断/确认
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const kitMock = vi.hoisted(() => vi.fn())
const saveMock = vi.hoisted(() => vi.fn())
const generateMock = vi.hoisted(() => vi.fn())
const adoptMock = vi.hoisted(() => vi.fn())
const checkMock = vi.hoisted(() => vi.fn())
const polishMock = vi.hoisted(() => vi.fn())
const exportPreviewMock = vi.hoisted(() => vi.fn())

vi.mock('../client/src/api', () => ({
  publishApi: { kit: kitMock, save: saveMock, generate: generateMock, adopt: adoptMock, check: checkMock, polish: polishMock },
  novelApi: { exportPreview: exportPreviewMock }
}))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))

import { PublishKitPanel } from '../client/src/pages/chapter/PublishKitPanel'
import { ExportPreviewModal } from '../client/src/pages/chapter/ExportPreviewModal'

const fields = [
  { key: 'book_title', label: '书名', kind: 'text', hint: '书名提示', value: '旧物证人', status: 'suggested', source: 'ai', updatedAt: '' },
  { key: 'blurb', label: '简介', kind: 'textarea', hint: '简介提示', value: '字'.repeat(60), status: 'suggested', source: 'ai', updatedAt: '' },
  { key: 'platform', label: '目标平台', kind: 'platform', hint: '', value: 'fanqie', status: 'confirmed', source: 'author', updatedAt: '' }
]
function kitData(): Record<string, unknown> {
  return {
    ok: true, novelId: 1, fields, platform: 'fanqie',
    profile: { key: 'fanqie', name: '番茄小说', status: 'reference', note: '参考说明' },
    platforms: [
      { key: 'generic', name: '通用（未指定平台）', status: 'reference', note: '', chapterWords: [1000, 5000], forms: [], ruleNotice: '参考规则' },
      { key: 'fanqie', name: '番茄小说', status: 'reference', note: '免费网文平台', chapterWords: [1800, 2600], forms: [], ruleNotice: '参考规则' }
    ],
    ruleNotice: '参考规则，正式发布前请按平台后台最新要求核对', statuses: ['suggested', 'confirmed', 'needs_verify', 'blank']
  }
}
function checkData(summary = { fail: 1, warn: 1, pass: 2 }): Record<string, unknown> {
  return {
    ok: true, platform: 'fanqie', platformName: '番茄小说', ruleNotice: '参考规则',
    summary,
    results: [
      { level: 'fail', field: 'blurb', code: 'BLURB_TOO_SHORT', message: '简介太短' },
      { level: 'warn', field: 'chapter', code: 'CHAPTER_WORDS_LOW', message: '第 1 章字数偏低' },
      { level: 'pass', field: 'book_title', code: 'TITLE_OK', message: '书名 4 字' }
    ]
  }
}

function wrap(ui: React.JSX.Element): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>)
}

describe('PublishKitPanel（发布资料与平台适配）', () => {
  beforeEach(() => {
    kitMock.mockResolvedValue(kitData())
    saveMock.mockResolvedValue({ ok: true, kit: kitData() })
    adoptMock.mockResolvedValue({ ok: true, field: { ...fields[0], status: 'confirmed' } })
    generateMock.mockResolvedValue({ ok: true, kit: kitData(), generated: { source: 'rule', degraded: true, message: '已返回规则草稿', fields: ['book_title', 'blurb'] } })
    checkMock.mockResolvedValue(checkData())
    polishMock.mockResolvedValue({
      ok: true, platform: 'fanqie', platformName: '番茄小说', ruleNotice: '参考规则', applied: true, content: 'x',
      perChapter: [{ chapterId: 1, title: '第一章', changed: true, applied: true, before: 'a', after: 'b', changes: [], fidelity: { ok: true, checkedNames: 0, missingNames: [], missingQuotes: [], changedNumbers: [] }, diff: { lines: [], added: 0, removed: 0 }, versionId: 1 }],
      changes: [{ chapterId: 1, chapterTitle: '第一章', rule: 'r', from: 'a', to: 'b' }], remaining: [], fidelity: { ok: true, checkedNames: 0, missingNames: [], missingQuotes: [], changedNumbers: [] }
    })
  })
  afterEach(() => { cleanup(); vi.clearAllMocks() })

  it('渲染面板：显示参考规则提示/平台下拉/字段状态；生成建议；编辑保存；采纳', async () => {
    wrap(<PublishKitPanel novelId={1} />)
    await waitFor(() => expect(screen.getByTestId('publish-panel')).toBeTruthy())
    await waitFor(() => expect((screen.getByTestId('publish-platform-select') as HTMLSelectElement).value).toBe('fanqie'))
    expect(screen.getByTestId('publish-rule-notice').textContent).toContain('参考规则')
    expect(screen.getByTestId('publish-status-book_title').textContent).toBe('建议')
    fireEvent.click(screen.getByTestId('publish-generate'))
    await waitFor(() => expect(generateMock).toHaveBeenCalledWith(1, 'fanqie'))
    fireEvent.change(screen.getByTestId('publish-field-blurb'), { target: { value: '字'.repeat(80) } })
    fireEvent.click(screen.getByTestId('publish-save'))
    await waitFor(() => expect(saveMock).toHaveBeenCalled())
    const body = saveMock.mock.calls.find((c) => Array.isArray(c[1]?.fields))![1] as { fields: Array<{ key: string; value: string; status: string; source: string }> }
    expect(body.fields.find((f) => f.key === 'blurb')?.value).toBe('字'.repeat(80))
    expect(body.fields.find((f) => f.key === 'blurb')?.status).toBe('suggested')
    expect(body.fields.find((f) => f.key === 'blurb')?.source).toBe('author')
    fireEvent.click(screen.getByTestId('publish-adopt-book_title'))
    await waitFor(() => expect(adoptMock).toHaveBeenCalledWith(1, 'book_title', 'author'))
  })

  it('检查列表显示失败/提醒；一键修复调用 polish 并复查', async () => {
    wrap(<PublishKitPanel novelId={1} />)
    await waitFor(() => expect((screen.getByTestId('publish-check-btn') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByTestId('publish-check-btn'))
    await waitFor(() => expect(checkMock).toHaveBeenCalledWith(1, { platform: 'fanqie' }))
    await waitFor(() => expect(screen.getByTestId('publish-check-list').textContent).toContain('简介太短'))
    const listText = screen.getByTestId('publish-check-list').textContent
    expect(listText).toContain('失败 1')
    expect(listText).toContain('提醒 1')
    expect(listText).toContain('第 1 章字数偏低')
    fireEvent.click(screen.getByTestId('publish-fix-btn'))
    await waitFor(() => expect(polishMock).toHaveBeenCalledWith(1, { platform: 'fanqie' }))
    await waitFor(() => expect(checkMock.mock.calls.length).toBeGreaterThanOrEqual(2))
  })
})

describe('ExportPreviewModal（导出前发布格式检查）', () => {
  const basePreview = {
    title: '旧物证人', inspiration: '灵感', chapters: [{ title: '第一章', content: '正文' }],
    publishCheck: { platform: 'fanqie', platformName: '番茄小说', ruleNotice: '参考规则', summary: { fail: 1, warn: 1, pass: 2 }, results: [
      { level: 'fail', field: 'blurb', code: 'BLURB_TOO_SHORT', message: '简介太短' },
      { level: 'warn', field: 'chapter', code: 'CHAPTER_WORDS_LOW', message: '字数偏低' },
      { level: 'pass', field: 'book_title', code: 'TITLE_OK', message: '书名 4 字' }
    ] }
  }
  afterEach(() => { cleanup(); vi.clearAllMocks() })

  it('存在 fail：显示阻断与列表、禁止下载；一键修复后重新拉取并恢复', async () => {
    exportPreviewMock.mockResolvedValueOnce(basePreview).mockResolvedValueOnce({ ...basePreview, publishCheck: { ...basePreview.publishCheck, summary: { fail: 0, warn: 0, pass: 5 }, results: [{ level: 'pass', field: 'book_title', code: 'TITLE_OK', message: '书名 4 字' }] } })
    polishMock.mockResolvedValue({ ok: true, changes: [], perChapter: [{ applied: true }], remaining: [] })
    const onDownload = vi.fn()
    render(<ExportPreviewModal novelId={1} format="txt" onClose={vi.fn()} onDownload={onDownload} downloadBusy={null} onToggleFormat={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('export-check-blocked')).toBeTruthy())
    expect(screen.getByTestId('export-check-list').textContent).toContain('简介太短')
    const dl = screen.getByText(/下载 TXT/).closest('button') as HTMLButtonElement
    expect(dl.disabled).toBe(true)
    fireEvent.click(screen.getByTestId('export-fix-btn'))
    await waitFor(() => expect(polishMock).toHaveBeenCalledWith(1, { platform: 'fanqie' }))
    await waitFor(() => expect(exportPreviewMock.mock.calls.length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(screen.queryByTestId('export-check-blocked')).toBeNull())
  })

  it('仅 warn：默认禁止下载，勾选确认后 onDownload 带 confirmWarnings=true', async () => {
    exportPreviewMock.mockResolvedValue({
      ...basePreview,
      publishCheck: { ...basePreview.publishCheck, summary: { fail: 0, warn: 1, pass: 4 }, results: [{ level: 'warn', field: 'chapter', code: 'CHAPTER_WORDS_LOW', message: '字数偏低' }] }
    })
    const onDownload = vi.fn()
    render(<ExportPreviewModal novelId={1} format="txt" onClose={vi.fn()} onDownload={onDownload} downloadBusy={null} onToggleFormat={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('export-warn-confirm')).toBeTruthy())
    const dl = (): HTMLButtonElement => screen.getByText(/下载 TXT/).closest('button') as HTMLButtonElement
    expect(dl().disabled).toBe(true)
    fireEvent.click(screen.getByTestId('export-warn-confirm'))
    await waitFor(() => expect(dl().disabled).toBe(false))
    fireEvent.click(dl())
    expect(onDownload).toHaveBeenCalledWith('txt', { confirmWarnings: true })
  })
})
