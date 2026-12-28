import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)
const scripts = join(process.cwd(), 'scripts/e2e')
const flows = ['quit-flow', 'draft-guard-flow']
let originalCode: typeof process.exitCode

beforeEach(() => {
  originalCode = process.exitCode
  vi.useFakeTimers()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  process.exitCode = originalCode
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// 加载实际走查入口，不加载 Electron、主进程、服务、模型或数据库。
type Scenario = 'quit' | 'exit' | 'throw' | 'no-server' | 'two-servers' | 'bad-path' | 'bad-port' |
  'no-closed' | 'no-wait' | 'write-error' | 'dirty'
function loadFlow(flow: string, scenario?: Scenario) {
  const exits: number[] = []
  const reports: Array<{ code: number, message: string, serverExit?: number, events: string[] }> = []
  const child = new EventEmitter()
  const utilityProcess = { fork: (_entry: string, _args: string[], _options: object) => child }
  const webContents = new EventEmitter()
  const win = Object.assign(new EventEmitter(), { webContents, isDestroyed: () => false })
  class BrowserWindow {
    static getAllWindows() { return [win] }
  }
  let stopping = false
  let stopped = false
  const app = Object.assign(new EventEmitter(), {
    setPath: vi.fn(),
    exit: (code = 0) => { exits.push(code) },
    quit: (): void => {
      app.emit('before-quit')
      if (scenario === 'dirty' && !stopping) {
        const unload = new Event('will-prevent-unload', { cancelable: true })
        webContents.emit('will-prevent-unload', unload)
        if (!unload.defaultPrevented) return
      }
      if (scenario !== 'no-closed' && !stopping) win.emit('closed')
      const event = new Event('will-quit', { cancelable: true })
      app.emit('will-quit', event)
      if (!event.defaultPrevented && !exits.length) exits.push(0)
    }
  })
  const fs = {
    mkdirSync: vi.fn(), mkdtempSync: () => '/isolated',
    writeFileSync: (_file: string, content: string) => {
      if (scenario === 'write-error') throw Error('写入失败')
      reports.push(JSON.parse(content))
    }
  }
  const env = {}
  const load = (id: string) => {
    if (id === 'electron') return { app, BrowserWindow, utilityProcess, dialog: {} }
    if (id === 'node:fs') return fs
    if (id === './capture.cjs' || id === './draft-guard-fixture.cjs') return {}
    if (id === './finish-desktop.cjs') return require(join(scripts, id))
    if (id.startsWith('node:')) return require(id)
    if (id !== join(scripts, '../../out/main/index.js')) throw Error('未知依赖 ' + id)
    if (scenario === 'quit' || scenario === 'exit') return app[scenario]()
    if (scenario === 'throw') throw Error('入口异常')
    app.on('will-quit', event => {
      if (stopped || scenario === 'no-wait') return
      event.preventDefault()
      stopping = true
    })
    if (scenario === 'bad-path') Object.assign(env, { AI_NOVEL_USER_DATA: '/other' })
    if (scenario === 'bad-port') Object.assign(env, { AI_NOVEL_PORT: '3000' })
    const fork = () => utilityProcess.fork('server', [], { serviceName: 'ai-novel-server', env })
    if (scenario !== 'no-server') fork()
    if (scenario === 'two-servers') fork()
    utilityProcess.fork('other', [], { serviceName: 'other' })
    app.emit('browser-window-created', {}, win)
  }
  const source = readFileSync(join(scripts, flow + '.cjs'), 'utf8')
  const finish = runInNewContext(source + '\n;finish', {
    __dirname: scripts, require: load, setTimeout, clearTimeout, console, process: { env }
  }) as (code: number, message: string) => void
  function release(code?: number) {
    if (code !== undefined) child.emit('exit', code)
    stopped = true
    app.quit()
  }
  return { app, win, child, finish, release, reports, exits }
}

describe.each(flows)('%s 退出证据与进程码一致', flow => {
  it.each(['quit', 'exit', 'throw', 'bad-path', 'bad-port'] as const)('加载主进程期间 %s 必须失败', startup => {
    const { exits, reports } = loadFlow(flow, startup)
    expect(exits).toEqual([1])
    expect(reports.at(-1)?.code).toBe(1)
  })

  it('走查中途关窗不误报成功', () => {
    const { app, release, exits, reports } = loadFlow(flow)
    app.quit()
    expect(exits).toEqual([])
    release(0)
    expect(exits).toEqual([1])
    expect(reports.at(-1)?.code).toBe(1)
  })

  it.each([0, 7])('完成之前不写成功，正常停服后只结算一次 %i', code => {
    const { finish, release, exits, reports } = loadFlow(flow)
    finish(code, '完成')
    finish(1, '重复调用')
    expect(exits).toEqual([])
    expect(reports).toHaveLength(0)
    release(0)
    vi.advanceTimersByTime(180000)
    expect(exits).toEqual([code])
    expect(process.exitCode).toBe(code)
    expect(reports).toHaveLength(1)
    expect(reports.at(-1)).toMatchObject({ code, serverExit: 0 })
    expect(reports[0].events).toEqual(['finish', 'before-quit', 'closed', 'waiting', 'server-exit', 'before-quit', 'leaving'])
  })

  it.each([2, undefined])('服务退出码为 %s 时走查失败', serverCode => {
    const { finish, release, reports, exits } = loadFlow(flow)
    finish(0, '完成')
    release(serverCode)
    vi.advanceTimersByTime(180000)
    expect(exits).toEqual([1])
    expect(reports.at(-1)?.code).toBe(1)
  })

  it('服务先于走查结束退出，即使返回 0 也失败', () => {
    const { finish, release, child, exits, reports } = loadFlow(flow)
    child.emit('exit', 0)
    finish(0, '完成')
    release()
    expect(exits).toEqual([1])
    expect(reports.at(-1)?.code).toBe(1)
  })

  it('停服超时，证据也应失败', () => {
    const { finish, reports, exits } = loadFlow(flow)
    finish(0, '完成')
    vi.advanceTimersByTime(15000)
    expect(exits).toEqual([1])
    expect(reports.at(-1)?.code).toBe(1)
  })

  it.each(['no-server', 'two-servers', 'no-closed', 'no-wait', 'dirty'] as const)('缺少成功条件 %s 时不保留探针 7', scenario => {
    const { finish, release, reports, exits } = loadFlow(flow, scenario)
    finish(7, '探针')
    release(0)
    expect(exits).toEqual([1])
    expect(process.exitCode).toBe(1)
    expect(reports).toHaveLength(1)
    expect(reports[0].code).toBe(1)
  })

  it('等待停服时重复退出不抢跑，首个失败信息保留', () => {
    const { app, finish, release, exits, reports } = loadFlow(flow)
    finish(1, '原始失败')
    app.quit()
    expect(exits).toEqual([])
    release(2)
    expect(exits).toEqual([1])
    expect(reports[0]).toMatchObject({ code: 1, message: '原始失败', serverExit: 2 })
  })

  it('停服超时后迟到的正常事件不能覆盖结果', () => {
    const { finish, release, exits, reports } = loadFlow(flow)
    finish(7, '探针')
    vi.advanceTimersByTime(15000)
    release(0)
    expect(exits).toEqual([1])
    expect(reports).toHaveLength(1)
    expect(reports[0].message).toMatch(/超时/)
  })

  it('写证据失败必须返回非零码', () => {
    const { finish, release, exits, reports } = loadFlow(flow, 'write-error')
    finish(0, '完成')
    release(0)
    expect(exits).toEqual([1])
    expect(reports).toEqual([])
  })

  it('主流程超时后仍按正常顺序停服', () => {
    const { release, exits, reports } = loadFlow(flow)
    vi.advanceTimersByTime(flow === 'quit-flow' ? 120000 : 180000)
    expect(exits).toEqual([])
    release(0)
    expect(exits).toEqual([1])
    expect(reports[0].message).toMatch(/走查超时/)
  })
})

describe('作者走查扫描数量', () => {
  const authorFlow = require('../scripts/e2e/author-flow.cjs')
  const scan = (displayed: number, issueCode = 'LENGTH_LOW', chapterId = 45, total = 1) => authorFlow({
    novelId: 11,
    api: async (path: string) => {
      if (path === '/novels/11/chapters') return { chapters: [{ id: 45, title: '第一章 雨夜账本' }] }
      if (path !== '/novels/11/consistency/issues?chapterId=45') throw Error('错误范围 ' + path)
      return { total, issues: [{ code: issueCode, chapterId }] }
    },
    step: async (name: string, action: () => Promise<void>) => {
      if (name.startsWith('新建第一章') || name.startsWith('检查正文·本章')) await action()
    },
    wait: vi.fn(), fill: vi.fn(), clickText: vi.fn(), shot: vi.fn(), bodyText: vi.fn(),
    js: async (expr: string) => expr.endsWith('.textContent') ? '重新扫描（' + displayed + ' 条）' : false
  })
  it('条数与同一章的实际问题吻合', async () => {
    await expect(scan(1)).resolves.toBeUndefined()
  })
  it.each([0, 999])('数字 %i 与造数不符时拒绝通过', async count => {
    await expect(scan(count)).rejects.toThrow(/扫描数量/)
  })
  it('服务返回数目相同但漏报短章时拒绝通过', async () => {
    await expect(scan(1, 'OTHER')).rejects.toThrow(/短章/)
  })
  it('其他章节的短章提醒不能替代当前章', async () => {
    await expect(scan(1, 'LENGTH_LOW', 46)).rejects.toThrow(/短章/)
  })
  it('拒绝服务端总数和明细数不匹配', async () => {
    await expect(scan(1, 'LENGTH_LOW', 45, 99)).rejects.toThrow(/扫描数量/)
  })
  it('修订、全书、切回本章、重开首章都按所选范围复核并记录实际条数', async () => {
    const requests: string[] = []
    const results: Array<{ scanScope: string, issueCount: number }> = []
    const endpoint = '/novels/11/chapters'
    const issues = '/novels/11/consistency/issues'
    const first = { id: 45, title: '第一章 雨夜账本', content: '雨夜的旧书店。账本落款处，林晚看见了明天的日期。' }
    const second = { id: 48, title: '第二章 失踪的落款', content: '' }
    await authorFlow({
      novelId: 11,
      win: { webContents: { insertText: vi.fn() } },
      api: async (path: string) => {
        if (path === endpoint) return { chapters: requests.length >= 4 ? [first, second] : [first] }
        if (path === endpoint + '/45') return { chapter: first }
        if (path === endpoint + '/48') return { chapter: second }
        requests.push(path)
        const entries = [{ code: 'LENGTH_LOW', chapterId: 45 }]
        if (path === issues) entries.push({ code: 'OTHER', chapterId: 45 })
        return { total: entries.length, issues: entries }
      },
      step: async (name: string, action: () => Promise<{ scanScope: string, issueCount: number }>) => {
        if (/^(章节执行页|开始手写|窄屏)/.test(name)) return
        const result = await action()
        if (result.scanScope) results.push(result)
      },
      wait: vi.fn(), fill: vi.fn(), clickText: vi.fn(), shot: vi.fn(), bodyText: vi.fn(),
      js: async (expr: string) => expr.endsWith('.textContent') ? '重新扫描（' + (requests.length === 2 ? 2 : 1) + ' 条）' : false
    })
    const chapter = issues + '?chapterId=45'
    expect(requests).toEqual([chapter, chapter, issues, chapter, chapter])
    expect(results.map(result => result.scanScope)).toEqual(['chapter', 'chapter', 'book', 'chapter', 'chapter'])
    expect(results.map(result => result.issueCount)).toEqual([1, 1, 2, 1, 1])
  })
})
