// @vitest-environment jsdom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkspaceSide } from '../client/src/pages/chapter/WorkspaceDrawers'
import { useWorkspaceDrawers } from '../client/src/pages/chapter/hooks/useWorkspaceDrawers'

const observers = new Set<() => void>()
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private notify: () => void) {}
    observe() { observers.add(this.notify) }
    disconnect() { observers.delete(this.notify) }
  })
  // 故意让折叠的内容也有矩形，复现 Chromium 尚保留 details 子元素尺寸的情况。
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (this: HTMLElement) {
    return (this.style.display === 'none' ? [] : [new DOMRect(0, 0, 50, 20)]) as unknown as DOMRectList
  })
})
afterEach(() => {
  cleanup()
  observers.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function Fixture({ hidden = false }: { hidden?: boolean }) {
  const [requested, setRequested] = useState<'chapters' | 'assistant' | null>(null)
  const drawer = useWorkspaceDrawers(requested, setRequested, hidden)
  return <div ref={drawer.root}>
    <div className="workspace-backdrop" onClick={drawer.close} />
    <div inert={!!drawer.panel}>
      <button data-open-side="chapters" onClick={() => setRequested('chapters')}>章节</button>
      <button data-open-side="assistant" onClick={() => setRequested('assistant')}>助手</button>
      <button onClick={() => setRequested('assistant')}>检查正文</button>
      <div className="cm-content" tabIndex={0} />
    </div>
    <WorkspaceSide drawer={drawer} side="chapters">
      <button>打开章节</button>
      <div role="alertdialog"><button>取消新建</button></div>
    </WorkspaceSide>
    <WorkspaceSide drawer={drawer} side="assistant">
      <input aria-label="草稿" />
      <details><summary>AI 对话</summary><div><input aria-label="未发内容" /></div></details>
      <button disabled>暂不可用</button>
    </WorkspaceSide>
  </div>
}
function resize(host: HTMLElement, mode: string) {
  host.querySelector<HTMLElement>('.workspace-backdrop')!.style.setProperty('--workspace-layout', mode)
  act(() => observers.forEach(notify => notify()))
}
function open(button: HTMLElement) {
  button.focus()
  fireEvent.click(button)
}

it('中等宽度只有章节按需展开，助手的检查请求不会在缩小时自动弹出', () => {
  const { container } = render(<Fixture />)
  resize(container, 'split')
  open(screen.getByText('检查正文'))
  resize(container, 'compact')
  expect(screen.queryByRole('dialog')).toBeNull()
  resize(container, 'split')
  const trigger = screen.getByText('章节')
  open(trigger)
  const dialog = screen.getByRole('dialog', { name: '章节与资料' })
  expect(dialog.getAttribute('aria-modal')).toBe('true')
  expect(document.activeElement).toBe(within(dialog).getByText('收起'))
  expect(trigger.closest('[inert]')).not.toBeNull()
  expect(screen.getByLabelText('草稿').closest('[inert]')).not.toBeNull()
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(trigger)
  expect(trigger.closest('[inert]')).toBeNull()
})

it('助手 Tab 双向循环跳过折叠区，关抽屉恢复检查入口，重新打开保留草稿', () => {
  const { container } = render(<Fixture />)
  resize(container, 'compact')
  const trigger = screen.getByText('检查正文')
  open(trigger)
  const first = screen.getByText('收起')
  const last = screen.getByText('AI 对话')
  expect(document.activeElement).toBe(first)
  fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(last)
  fireEvent.keyDown(last, { key: 'Tab' })
  expect(document.activeElement).toBe(first)
  fireEvent.change(screen.getByLabelText('草稿'), { target: { value: '未发的草稿' } })
  fireEvent.click(first)
  expect(document.activeElement).toBe(trigger)
  open(screen.getByText('助手'))
  expect((screen.getByLabelText('草稿') as HTMLInputElement).value).toBe('未发的草稿')
  fireEvent.click(container.querySelector('.workspace-backdrop')!)
  expect(document.activeElement).toBe(screen.getByText('助手'))
})

it('由抽屉转为常驻栏时清理焦点和遮罩，继续缩放不重复弹出', () => {
  const { container } = render(<Fixture />)
  resize(container, 'compact')
  const trigger = screen.getByText('助手')
  open(trigger)
  trigger.style.display = 'none'
  resize(container, 'split')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(container.querySelector('.cm-content'))
  resize(container, 'compact')
  expect(screen.queryByRole('dialog')).toBeNull()
  open(screen.getByText('章节'))
  resize(container, 'split')
  expect(screen.getByRole('dialog', { name: '章节与资料' })).toBeTruthy()
  resize(container, 'wide')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(container.querySelector('[inert]')).toBeNull()
})

it('嵌套对话框和输入法优先处理 Escape，专注模式不会残留抽屉', () => {
  const { container, rerender } = render(<Fixture />)
  resize(container, 'compact')
  open(screen.getByText('章节'))
  fireEvent.keyDown(screen.getByText('取消新建'), { key: 'Escape' })
  fireEvent.keyDown(screen.getByText('收起'), { key: 'Escape', isComposing: true })
  expect(screen.getByRole('dialog', { name: '章节与资料' })).toBeTruthy()
  rerender(<Fixture hidden />)
  expect(screen.queryByRole('dialog')).toBeNull()
  rerender(<Fixture />)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('只在所属工作区响应按键，其他实例和外部控件保留焦点', () => {
  const first = render(<Fixture />)
  const other = render(<Fixture />)
  resize(first.container, 'compact')
  resize(other.container, 'compact')
  open(within(first.container).getByText('章节'))
  const outside = within(other.container).getByText('检查正文')
  outside.focus()
  fireEvent.keyDown(outside, { key: 'Escape' })
  expect(within(first.container).getByRole('dialog')).toBeTruthy()
  resize(first.container, 'wide')
  expect(document.activeElement).toBe(outside)
  expect(screen.queryByRole('dialog')).toBeNull()
  const ids = Array.from(document.querySelectorAll('.workspace-side'), el => el.id)
  expect(new Set(ids).size).toBe(4)
})

it('取消工作区外的标题对话框后回到原处，再次按 Escape 才收起章节抽屉', () => {
  function Example({ visible = false }: { visible?: boolean }) {
    return <>
      {visible && <div role="dialog" aria-label="新章节标题"><input autoFocus aria-label="新标题" /></div>}
      <Fixture />
    </>
  }
  const { container, rerender } = render(<Example />)
  resize(container, 'compact')
  const trigger = screen.getByText('章节')
  open(trigger)
  const button = screen.getByText('打开章节')
  button.focus()
  rerender(<Example visible />)
  expect(document.activeElement).toBe(screen.getByLabelText('新标题'))
  rerender(<Example />)
  expect(document.activeElement).toBe(button)
  fireEvent.keyDown(button, { key: 'Escape' })
  expect(document.activeElement).toBe(trigger)
  expect(screen.queryByRole('dialog')).toBeNull()
})
