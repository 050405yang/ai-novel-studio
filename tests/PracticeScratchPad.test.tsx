// @vitest-environment jsdom
// CP-1227 交互测试：与 PracticeScratchPad.tsx 放同目录即可跑（jsdom + @testing-library/react + vitest）。
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PracticeScratchPad } from '../client/src/components/PracticeScratchPad'
import { scratchStats, usePracticeScratch } from '../client/src/components/usePracticeScratch'

afterEach(cleanup)
beforeEach(() => { localStorage.clear(); sessionStorage.clear() })

function Plain({ novelId, exerciseId, before, after }: { novelId: number; exerciseId: string; before: string; after: string }): React.JSX.Element {
  return <PracticeScratchPad novelId={novelId} exerciseId={exerciseId} beforeHint={before} afterHint={after} />
}

/** 模拟 WritingPracticeCard：卡片折叠/展开时卸载再挂载内层，但 control 留在父组件。 */
function CollapsibleHarness(): React.JSX.Element {
  const [open, setOpen] = useState(true)
  const control = usePracticeScratch(1)
  return (
    <div>
      <button data-testid="toggle" onClick={() => setOpen((v) => !v)}>toggle</button>
      {open && <PracticeScratchPad novelId={1} exerciseId="slow-scene" beforeHint="原句甲" afterHint="试改甲" control={control} />}
    </div>
  )
}

const ta = (name: string) => screen.getByLabelText(name) as HTMLTextAreaElement

describe('CP-1227 小练笔：手动输入与对照', () => {
  it('初始两栏为空（不自动取正文或例句），并说明清空时机', () => {
    render(<Plain novelId={1} exerciseId="slow-scene" before="卡片原句" after="卡片试改" />)
    expect(ta('你的原句').value).toBe('')
    expect(ta('你的试改').value).toBe('')
    expect(screen.getByTestId('practice-scratch-note').textContent).toContain('换书、离开本页或刷新即清空')
    expect(screen.getByTestId('scratch-clear').hasAttribute('disabled')).toBe(true)
  })

  it('两栏手动输入后显示字数与增减，并且不写任何浏览器存储', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    render(<Plain novelId={1} exerciseId="slow-scene" before="卡片原句" after="卡片试改" />)
    fireEvent.change(ta('你的原句'), { target: { value: '守桥的阿婆五点收摊。' } })
    fireEvent.change(ta('你的试改'), { target: { value: '五点，桥头的竹凳少了一把。' } })
    const compare = screen.getByTestId('practice-scratch-compare').textContent ?? ''
    expect(compare).toContain('原句 10 字')
    expect(compare).toContain('试改 13 字')
    expect(compare).toContain('多 3 字')
    expect(compare).toContain('句子已改动')
    expect(scratchStats({ before: 'abc', after: 'abcd' })).toEqual({ beforeChars: 3, afterChars: 4, delta: 1, changed: true })
    expect(setItem).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('「填入卡片例句」仅在空草稿时可用，点击后填入并可比较', () => {
    render(<Plain novelId={1} exerciseId="slow-scene" before="卡片原句" after="卡片试改" />)
    const fill = screen.getByTestId('scratch-fill') as HTMLButtonElement
    expect(fill.disabled).toBe(false)
    fireEvent.click(fill)
    expect(ta('你的原句').value).toBe('卡片原句')
    expect(ta('你的试改').value).toBe('卡片试改')
    expect(screen.getByTestId('practice-scratch-compare').textContent).toContain('句子已改动')
    expect((screen.getByTestId('scratch-fill') as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('CP-1227 清空时机与不误丢', () => {
  it('换一道练习题（exerciseId 变化）不清空已写内容', () => {
    const { rerender } = render(<Plain novelId={1} exerciseId="slow-scene" before="甲" after="乙" />)
    fireEvent.change(ta('你的原句'), { target: { value: '我的原句' } })
    rerender(<Plain novelId={1} exerciseId="mystery-scene" before="丙" after="丁" />)
    expect(ta('你的原句').value).toBe('我的原句')
  })

  it('收起卡片再展开（内层卸载重挂载）不清空——草稿由父组件 control 持有', () => {
    render(<CollapsibleHarness />)
    fireEvent.change(ta('你的原句'), { target: { value: '折叠前的句子' } })
    fireEvent.click(screen.getByTestId('toggle'))
    expect(screen.queryByTestId('practice-scratch')).toBeNull()
    fireEvent.click(screen.getByTestId('toggle'))
    expect(ta('你的原句').value).toBe('折叠前的句子')
  })

  it('换书立即清空，切回原书也不会把旧书草稿带回来', () => {
    const { rerender } = render(<Plain novelId={1} exerciseId="slow-scene" before="甲" after="乙" />)
    fireEvent.change(ta('你的原句'), { target: { value: 'A 书的私稿' } })
    rerender(<Plain novelId={2} exerciseId="slow-scene" before="甲" after="乙" />)
    expect(ta('你的原句').value).toBe('')
    expect(screen.getByTestId('practice-scratch-compare').textContent).not.toContain('A 书的私稿')
    rerender(<Plain novelId={1} exerciseId="slow-scene" before="甲" after="乙" />)
    expect(ta('你的原句').value).toBe('')
  })

  it('清空只针对当时的练笔和题目，输入法取消组字不触发取消确认', () => {
    const view = render(<Plain novelId={1} exerciseId="slow-scene" before="甲" after="乙" />)
    fireEvent.change(ta('你的原句'), { target: { value: '山上亮起灯。' } })
    fireEvent.click(screen.getByTestId('scratch-clear'))
    fireEvent.keyDown(ta('你的原句'), { key: 'Escape', isComposing: true })
    expect(screen.getByTestId('scratch-clear-confirm')).toBeTruthy()
    fireEvent.change(ta('你的试改'), { target: { value: '山上又亮起一盏灯。' } })
    expect(screen.queryByTestId('scratch-clear-confirm')).toBeNull()
    fireEvent.click(screen.getByTestId('scratch-clear'))
    view.rerender(<Plain novelId={1} exerciseId="new-scene" before="丙" after="丁" />)
    expect(screen.queryByTestId('scratch-clear-confirm')).toBeNull()
    expect(ta('你的试改').value).toBe('山上又亮起一盏灯。')
  })

  it('清空需二次确认；取消/Esc 保留内容，确认后两栏归零', () => {
    render(<Plain novelId={1} exerciseId="slow-scene" before="甲" after="乙" />)
    fireEvent.change(ta('你的原句'), { target: { value: '待清空的原句' } })
    fireEvent.click(screen.getByTestId('scratch-clear'))
    expect(ta('你的原句').value).toBe('待清空的原句')
    fireEvent.click(screen.getByTestId('scratch-clear-cancel'))
    expect(ta('你的原句').value).toBe('待清空的原句')
    fireEvent.click(screen.getByTestId('scratch-clear'))
    fireEvent.keyDown(screen.getByTestId('practice-scratch'), { key: 'Escape' })
    expect(screen.queryByTestId('scratch-clear-confirm')).toBeNull()
    expect(ta('你的原句').value).toBe('待清空的原句')
    fireEvent.click(screen.getByTestId('scratch-clear'))
    fireEvent.click(screen.getByTestId('scratch-clear-confirm'))
    expect(ta('你的原句').value).toBe('')
    expect(ta('你的试改').value).toBe('')
    expect((screen.getByTestId('scratch-clear') as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('CP-1227 键盘与可访问性', () => {
  it('所有控件都是原生可聚焦元素且按 DOM 顺序可达；不劫持全局快捷键', () => {
    render(<Plain novelId={1} exerciseId="slow-scene" before="甲" after="乙" />)
    const before = ta('你的原句')
    const afterTa = ta('你的试改')
    expect(before.tabIndex).toBeGreaterThanOrEqual(0)
    expect(afterTa.tabIndex).toBeGreaterThanOrEqual(0)
    const buttons = screen.getAllByRole('button') as HTMLButtonElement[]
    expect(buttons.every((b) => b.type === 'button' && b.tabIndex >= 0)).toBe(true)
    const order = [before, afterTa, ...buttons]
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
    const compare = screen.getByTestId('practice-scratch-compare')
    expect(compare.getAttribute('aria-live')).toBe('polite')
  })
})
