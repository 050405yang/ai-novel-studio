// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ToastContext } from '../client/src/components/toastGlobal'
import { AppearancePanel } from '../client/src/pages/settings/AppearancePanel'
import { openRestoreDialog } from '../client/src/pages/settings/openRestoreDialog'
import { registerChapterDraftCheck } from '../client/src/services/chapterDraftGuard'

const toast = vi.fn()
const restore = vi.fn()
const reload = vi.fn()
const shortcut = vi.fn()
const showModal = vi.fn(function (this: HTMLDialogElement) {
  this.open = true
  this.querySelector('button')?.focus()
})
const proto = HTMLDialogElement.prototype
const originalShow = Object.getOwnPropertyDescriptor(proto, 'showModal')
const originalClose = Object.getOwnPropertyDescriptor(proto, 'close')
let dirty = false
let unregister: () => void

beforeEach(() => {
  vi.clearAllMocks()
  dirty = false
  unregister = registerChapterDraftCheck(() => dirty)
  vi.stubGlobal('novelStudio', { restoreBackup: restore, getAutoBackupInfo: async () => null })
  // jsdom 无原生模态实现。验证 showModal 调用和生命周期，键盘拦截仍运行真实 DOM 事件。
  Object.defineProperty(proto, 'showModal', { configurable: true, value: showModal })
  Object.defineProperty(proto, 'close', { configurable: true, value(this: HTMLDialogElement) { this.open = false } })
  window.addEventListener('keydown', shortcut)
})

afterEach(() => {
  act(() => { window.dispatchEvent(new Event('pagehide')) })
  cleanup()
  unregister()
  window.removeEventListener('keydown', shortcut)
  vi.unstubAllGlobals()
  if (originalShow) Object.defineProperty(proto, 'showModal', originalShow)
  else Reflect.deleteProperty(proto, 'showModal')
  if (originalClose) Object.defineProperty(proto, 'close', originalClose)
  else Reflect.deleteProperty(proto, 'close')
})

function settings() {
  return render(<ToastContext.Provider value={{ toast }}><AppearancePanel /></ToastContext.Provider>)
}

function open(): void {
  act(() => openRestoreDialog(toast, reload))
}

function confirm(): void {
  fireEvent.click(screen.getByRole('button', { name: '恢复' }))
}

function expectLocked(): void {
  const dialog = screen.getByRole('dialog', { name: '从备份恢复' }) as HTMLDialogElement
  expect(dialog.open).toBe(true)
  fireEvent.keyDown(dialog, { key: 'k', ctrlKey: true })
  fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true })
  expect(shortcut).not.toHaveBeenCalled()
}

describe('备份恢复保护', () => {
  it('在设置页拦截未保存的正文，确认期间变脏也不能提交', async () => {
    settings()
    const button = screen.getByRole('button', { name: /从备份恢复/ })
    dirty = true
    fireEvent.click(button)
    expect(showModal).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('保存正文'))
    dirty = false
    fireEvent.click(button)
    expect(screen.getByText(/覆盖当前全部数据.*未保存正文会丢失，请先保存.*页面会重新加载/)).toBeTruthy()
    dirty = true
    confirm()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(toast).toHaveBeenCalledTimes(2)
    expect(restore).not.toHaveBeenCalled()
  })

  it('确认时锁住背景和快捷键，可按 Escape 或点击取消退出', () => {
    open()
    open()
    expect(showModal).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '取消' }))
    expectLocked()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    open()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(shortcut).toHaveBeenCalledTimes(1)
    expect(restore).not.toHaveBeenCalled()
  })

  it('选择文件取消、明确失败、请求异常后都能重新发起恢复', async () => {
    restore.mockResolvedValueOnce({ ok: false, canceled: true })
      .mockResolvedValueOnce({ ok: false, error: '备份不完整' })
      .mockRejectedValueOnce(new Error('IPC error'))
      .mockResolvedValueOnce({ ok: true })
    for (let i = 0; i < 3; i++) {
      open()
      confirm()
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(toast).toHaveBeenCalledTimes(i)
      expect(reload).not.toHaveBeenCalled()
    }
    expect(toast).toHaveBeenCalledWith('error', '备份不完整')
    open()
    confirm()
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    expect(restore).toHaveBeenCalledTimes(4)
    expectLocked()
  })

  it('重复提交只恢复一次，设置页卸载、Esc 和原生取消事件均不能提前解锁', async () => {
    let finish!: () => void
    restore.mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve({ ok: true }) }))
    const { unmount } = settings()
    open()
    const button = screen.getByRole('button', { name: '恢复' })
    act(() => { button.click(); button.click() })
    unmount()
    open()
    expect(restore).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status').textContent).toContain('恢复期间')
    fireEvent.keyDown(window, { key: 'Escape' })
    const cancel = new Event('cancel', { cancelable: true })
    fireEvent(screen.getByRole('dialog'), cancel)
    expect(cancel.defaultPrevented).toBe(true)
    expectLocked()
    await act(async () => { finish() })
    expect(reload).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status').textContent).toContain('正在重新加载')
    fireEvent.keyDown(window, { key: 'Escape' })
    expectLocked()
  })

  it('数据已替换而重载异常时，提示重启且不恢复旧页面编辑', async () => {
    restore.mockResolvedValueOnce({ ok: true })
    reload.mockImplementationOnce(() => { throw new Error('reload failed') })
    open()
    confirm()
    await screen.findByText(/请关闭并重新打开应用/)
    expectLocked()
    expect(toast).not.toHaveBeenCalled()
  })
})
