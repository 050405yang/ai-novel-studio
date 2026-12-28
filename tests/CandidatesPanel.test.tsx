// @vitest-environment jsdom
// CP-1402：可合入 tests/CandidatesPanel.test.tsx（jsdom + @testing-library/react + vitest）。
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CandidatesPanel } from '../client/src/pages/chapter/CandidatesPanel'
import type { CandidateDraft } from '../client/src/pages/chapter/types'

afterEach(cleanup)

function makeCandidate(overrides: Partial<CandidateDraft> = {}): CandidateDraft {
  return {
    index: 0,
    note: '候选 1',
    content: '第一份候选的正文。',
    wordCount: 8,
    versionId: 101,
    ...overrides
  }
}

describe('CandidatesPanel', () => {
  it('显示候选数量与版本历史说明，关闭按钮可用且不自动采用任何候选', () => {
    const onAdopt = vi.fn()
    const onClose = vi.fn()
    render(
      <CandidatesPanel
        candidates={[makeCandidate(), makeCandidate({ index: 1, note: '候选 2', content: '第二份候选正文。', versionId: 102 })]}
        busy={false}
        onAdopt={onAdopt}
        onClose={onClose}
      />
    )

    expect(screen.getByRole('heading', { name: '候选对比（2 份）' })).toBeTruthy()
    expect(screen.getByText(/每份候选已存入版本历史/)).toBeTruthy()
    expect(screen.getAllByRole('article')).toHaveLength(2)
    expect(onAdopt).not.toHaveBeenCalled()

    const close = screen.getByRole('button', { name: '关闭候选对比' })
    expect(close.tagName).toBe('BUTTON')
    expect(close.getAttribute('title')).toBe('关闭')
    fireEvent.click(close)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('长文默认只显示开头与收尾节选，查看全文可展开并收起', () => {
    const long = `开头甲乙丙${'中'.repeat(900)}收尾丁戊己`
    const candidate = makeCandidate({ content: long, wordCount: long.length, versionId: 201 })
    render(<CandidatesPanel candidates={[candidate]} busy={false} onAdopt={vi.fn()} onClose={vi.fn()} />)

    expect(screen.queryByText(long)).toBeNull()
    expect(screen.getByText(/^开头甲乙丙/)).toBeTruthy()
    expect(screen.getByText(/收尾丁戊己$/)).toBeTruthy()

    const toggle = screen.getByRole('button', { name: '查看全文' })
    expect(toggle.tagName).toBe('BUTTON')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    const bodyId = toggle.getAttribute('aria-controls')
    expect(bodyId).toBeTruthy()
    expect(document.getElementById(bodyId as string)).toBeTruthy()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(long)).toBeTruthy()
    expect(screen.getByRole('button', { name: '收起全文' })).toBe(toggle)

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(long)).toBeNull()
    expect(screen.getByText(/^开头甲乙丙/)).toBeTruthy()
  })

  it('节选两端按完整码点取字，不拆开生僻字和图符', () => {
    const content = '甲'.repeat(599) + '𠮷' + '仅全文可见' + '🐚' + '乙'.repeat(199)
    const candidate = makeCandidate({ content })
    render(<CandidatesPanel candidates={[candidate]} busy={false} onAdopt={vi.fn()} onClose={vi.fn()} />)
    const preview = screen.getByRole('article').textContent
    expect(preview).toContain('甲𠮷')
    expect(preview).toContain('🐚乙')
    expect(preview).not.toContain('仅全文可见')
    fireEvent.click(screen.getByRole('button', { name: '查看全文' }))
    expect(screen.getByText(content)).toBeTruthy()
  })

  it('空文本和纯空白正文给出占位提示，查看全文禁用且不崩溃', () => {
    const blank = makeCandidate({ content: '   \n  ', wordCount: 0, versionId: 301, note: '候选 1' })
    const empty = makeCandidate({ content: '', wordCount: 0, versionId: 302, note: '候选 2', index: 1 })
    render(<CandidatesPanel candidates={[blank, empty]} busy={false} onAdopt={vi.fn()} onClose={vi.fn()} />)

    expect(screen.getAllByText('（此候选暂无正文）')).toHaveLength(2)
    for (const button of screen.getAllByRole('button', { name: /采用为正文/ })) {
      expect((button as HTMLButtonElement).disabled).toBe(true)
    }
    for (const toggle of screen.getAllByRole('button', { name: '查看全文' })) {
      expect((toggle as HTMLButtonElement).disabled).toBe(true)
    }
    expect(screen.queryByText('开头')).toBeNull()
    expect(screen.queryByText('收尾')).toBeNull()
  })

  it('忙时保护：所有采用按钮禁用且点击无效；空闲时只把作者点选的那份交给 onAdopt', () => {
    const first = makeCandidate({ versionId: 401, note: '候选 1' })
    const second = makeCandidate({ versionId: 402, note: '候选 2', index: 1, content: '第二份。' })
    const onAdopt = vi.fn()
    const { rerender } = render(
      <CandidatesPanel candidates={[first, second]} busy onAdopt={onAdopt} onClose={vi.fn()} />
    )

    expect(screen.getByRole('region', { name: '候选对比' }).getAttribute('aria-busy')).toBe('true')
    const busyButtons = screen.getAllByRole('button', { name: /采用为正文/ })
    expect(busyButtons).toHaveLength(2)
    for (const button of busyButtons) {
      expect((button as HTMLButtonElement).disabled).toBe(true)
      fireEvent.click(button)
    }
    expect(onAdopt).not.toHaveBeenCalled()

    rerender(<CandidatesPanel candidates={[first, second]} busy={false} onAdopt={onAdopt} onClose={vi.fn()} />)
    const secondCard = screen.getByRole('article', { name: /候选 2/ })
    fireEvent.click(within(secondCard).getByRole('button', { name: /采用为正文/ }))

    expect(onAdopt).toHaveBeenCalledTimes(1)
    expect(onAdopt).toHaveBeenCalledWith(second)
    expect(screen.getByRole('region', { name: '候选对比' }).getAttribute('aria-busy')).toBe('false')
  })

  it('重复字句的多份候选各自独立，展开状态互不影响且采用对象准确', () => {
    const repeated = `${'重复句子。'.repeat(200)}结尾标记`
    const first = makeCandidate({ versionId: 501, note: '候选 1', content: repeated, wordCount: repeated.length })
    const second = makeCandidate({ versionId: 502, note: '候选 2', index: 1, content: repeated, wordCount: repeated.length })
    const onAdopt = vi.fn()
    render(<CandidatesPanel candidates={[first, second]} busy={false} onAdopt={onAdopt} onClose={vi.fn()} />)

    const cards = screen.getAllByRole('article')
    expect(cards).toHaveLength(2)
    const firstToggle = within(cards[0]).getByRole('button', { name: '查看全文' })
    const secondToggle = within(cards[1]).getByRole('button', { name: '查看全文' })
    expect(firstToggle.getAttribute('aria-controls')).not.toBe(secondToggle.getAttribute('aria-controls'))

    fireEvent.click(firstToggle)
    expect(within(cards[0]).getByText(repeated)).toBeTruthy()
    expect(within(cards[0]).getByRole('button', { name: '收起全文' })).toBe(firstToggle)
    expect(within(cards[1]).getByRole('button', { name: '查看全文' })).toBe(secondToggle)
    expect(within(cards[1]).queryByText(repeated)).toBeNull()

    fireEvent.click(within(cards[1]).getByRole('button', { name: /采用为正文/ }))
    expect(onAdopt).toHaveBeenCalledTimes(1)
    expect(onAdopt).toHaveBeenCalledWith(second)
  })

  it('可访问性：标题、卡片名称、字数和按钮角色都可由读屏读取', () => {
    const candidate = makeCandidate({ note: '候选 1', wordCount: 1234, versionId: 601 })
    render(<CandidatesPanel candidates={[candidate]} busy={false} onAdopt={vi.fn()} onClose={vi.fn()} />)

    expect(screen.getByRole('heading', { level: 3, name: '候选对比（1 份）' })).toBeTruthy()
    expect(screen.getByRole('article', { name: /候选 1，.*1[,，]?234 字/ })).toBeTruthy()
    for (const button of screen.getAllByRole('button')) {
      expect(button.tagName).toBe('BUTTON')
      expect((button.getAttribute('aria-label') || button.textContent || '').trim().length).toBeGreaterThan(0)
    }
  })
})
