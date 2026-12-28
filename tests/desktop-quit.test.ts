import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'

const hooks = vi.hoisted(() => ({
  quit: vi.fn<() => void>(),
  on: vi.fn(),
  shutdown: vi.fn<() => Promise<void>>(),
  createWindow: vi.fn(),
  clear: vi.fn(),
  getWindow: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    on: hooks.on, quit: hooks.quit
  },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: {}
}))
vi.mock('../electron/state', () => ({ getMainWindow: hooks.getWindow, setMainWindow: hooks.clear }))
vi.mock('../electron/window', () => ({ createMenu: vi.fn(), createWindow: hooks.createWindow }))
vi.mock('../electron/serverProcess', () => ({ getDataDir: () => '/isolated', startServer: vi.fn() }))
vi.mock('../electron/restore', () => ({ recoverInterruptedRestore: vi.fn() }))
vi.mock('../electron/ipc', () => ({ registerIpcHandlers: vi.fn(), runAutoBackup: vi.fn(), setStartServerRef: vi.fn() }))
vi.mock('../electron/theme', () => ({ registerThemeIpc: vi.fn() }))
vi.mock('../electron/updater', () => ({ initUpdater: vi.fn(), checkForUpdatesQuietly: vi.fn() }))
vi.mock('../electron/shutdown', () => ({ shutdownServer: hooks.shutdown }))

let app: EventEmitter
let dirty: boolean
let exited: boolean
let complete: () => void
let fail: (err: Error) => void
const flush = () => vi.advanceTimersByTimeAsync(0)

function prevented(type: string) {
  const e = new Event(type, { cancelable: true })
  app.emit(type, e)
  return e.defaultPrevented
}

beforeEach(async () => {
  vi.resetModules()
  vi.resetAllMocks()
  vi.useFakeTimers()
  app = new EventEmitter()
  dirty = true
  exited = false
  hooks.on.mockImplementation(app.on.bind(app))
  hooks.quit.mockImplementation(() => {
    // Electron 先询问主进程，再允许 renderer 拒绝，全部窗口关闭才会发 will-quit。
    if (prevented('before-quit') || dirty || prevented('will-quit')) return
    exited = true
  })
  hooks.shutdown.mockReturnValue(new Promise<void>((resolve, reject) => { complete = resolve; fail = reject }))
  await import('../electron/main')
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('桌面退出和正文保护', () => {
  it('菜单退出被草稿拦下后，服务和窗口仍可用，后续真正退出才停服', async () => {
    const show = vi.fn()
    hooks.getWindow.mockReturnValue({ show, focus: vi.fn(), isMinimized: () => false, isDestroyed: () => false })
    hooks.quit()
    hooks.quit()
    app.emit('second-instance')
    expect(show).toHaveBeenCalledOnce()
    expect(hooks.clear).not.toHaveBeenCalled()
    expect(hooks.shutdown).not.toHaveBeenCalled()
    expect(exited).toBe(false)
    dirty = false
    hooks.quit()
    expect(hooks.shutdown).toHaveBeenCalledOnce()
    expect(hooks.clear).toHaveBeenCalledWith(null)
    expect(exited).toBe(false)
    complete()
    await flush()
    expect(exited).toBe(true)
    expect(hooks.shutdown).toHaveBeenCalledOnce()
  })

  it('等待停服时重复退出和再次激活都不提前结束或重建窗口', async () => {
    dirty = false
    expect(hooks.createWindow).toHaveBeenCalledOnce()
    hooks.quit()
    hooks.quit()
    app.emit('activate')
    expect(hooks.createWindow).toHaveBeenCalledOnce()
    expect(hooks.shutdown).toHaveBeenCalledOnce()
    expect(exited).toBe(false)
    complete()
    await flush()
    expect(exited).toBe(true)
  })

  it('点击关闭后遵循平台惯例，已销毁的窗口不会被第二实例唤起', async () => {
    const show = vi.fn()
    hooks.getWindow.mockReturnValue({ show, isDestroyed: () => true })
    app.emit('second-instance')
    expect(show).not.toHaveBeenCalled()
    dirty = false
    app.emit('window-all-closed')
    if (process.platform === 'darwin') {
      expect(hooks.shutdown).not.toHaveBeenCalled()
      hooks.quit()
    }
    expect(hooks.shutdown).toHaveBeenCalledOnce()
    complete()
    await flush()
    expect(exited).toBe(true)
  })

  it('停服异常只记一次错误，最终仍退出', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    dirty = false
    hooks.quit()
    fail(new Error('模拟异常退出'))
    await flush()
    expect(exited).toBe(true)
    expect(log).toHaveBeenCalledOnce()
    expect(hooks.shutdown).toHaveBeenCalledOnce()
  })
})
