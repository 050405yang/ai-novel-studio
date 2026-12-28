import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'

const require = createRequire(import.meta.url)
const { finishDesktop } = require('../scripts/e2e/finish-desktop.cjs')
let originalCode: typeof process.exitCode

function run(code: number) {
  const app = Object.assign(new EventEmitter(), { quit: vi.fn(), exit: vi.fn() })
  const webContents = new EventEmitter()
  const BrowserWindow = { getAllWindows: () => [{ isDestroyed: () => false, webContents }] }
  finishDesktop(app, BrowserWindow, code)
  const attempt = (pending = false) => {
    const e = new Event('will-quit', { cancelable: true })
    if (pending) e.preventDefault()
    app.emit('will-quit', e)
  }
  return { app, webContents, BrowserWindow, attempt }
}

beforeEach(() => {
  originalCode = process.exitCode
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  process.exitCode = originalCode
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('桌面走查收尾', () => {
  it.each([0, 1, 7])('等待主进程放行并保留初次退出码 %i', code => {
    const { app, BrowserWindow, attempt } = run(code)
    attempt(true)
    attempt(true)
    finishDesktop(app, BrowserWindow, 0)
    expect(app.quit).toHaveBeenCalledOnce()
    expect(app.exit).not.toHaveBeenCalled()
    attempt()
    attempt()
    vi.advanceTimersByTime(20000)
    expect(process.exitCode).toBe(code)
    expect(app.exit).toHaveBeenCalledExactlyOnceWith(code)
  })

  it.each([0, 7])('走查中残留草稿时不挂起也不报成功，输入 %i', code => {
    const { app, webContents, attempt } = run(code)
    const event = new Event('will-prevent-unload', { cancelable: true })
    webContents.emit('will-prevent-unload', event)
    expect(event.defaultPrevented).toBe(true)
    attempt(true)
    expect(app.exit).not.toHaveBeenCalled()
    attempt()
    expect(app.exit).toHaveBeenCalledExactlyOnceWith(code || 1)
  })

  it.each([0, 7])('收尾超时不会改写为成功，输入 %i', code => {
    const { app, attempt } = run(code)
    attempt(true)
    vi.advanceTimersByTime(15000)
    expect(app.exit).toHaveBeenCalledExactlyOnceWith(code || 1)
  })
})
