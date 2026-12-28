// 仅给独立桌面走查使用。主进程先拦下第一轮 will-quit 等待本地服务退出。
// 只在真正获准退出时交回首个测试结果，避免立即 app.exit() 截断停服或把非零码改成 0。
const finishing = new WeakSet()
function finishDesktop(app, BrowserWindow, code) {
  if (finishing.has(app)) return
  finishing.add(app)
  let result = Number.isInteger(code) ? code : 1
  let ended = false
  function exit() {
    if (ended) return
    ended = true
    clearTimeout(timer)
    process.exitCode = result
    app.exit(result)
  }
  const timer = setTimeout(() => {
    console.error('[desktop-e2e] 退出超时')
    result ||= 1
    exit()
  }, 15000)
  app.on('will-quit', event => {
    if (!event.defaultPrevented) exit()
  })
  quitWindows(app, BrowserWindow, () => { result ||= 1 })
}

function quitWindows(app, BrowserWindow, onDirty) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    win.webContents.once('will-prevent-unload', event => {
      // 只对走查独占的隔离窗口放行，防止故障注入留下脏页后无限等待。
      console.error('[desktop-e2e] 结束走查时仍有未保存的正文')
      onDirty()
      event.preventDefault()
    })
  }
  app.quit()
}

// 关窗和保稿场景还需验证实际停服顺序。加载主进程前接管走查专用进程的出口，
// 把提前退出、停服超时和正常结束都交给 settle，避免两个 will-quit 监听器各写一次结果。
function watchDesktopExit({ app, BrowserWindow, utilityProcess, data, timeout, timeoutMessage, report }) {
  const nativeExit = app.exit.bind(app)
  const state = { events: [], servers: 0, serverExit: undefined }
  const { events } = state
  let outcome
  let failure
  let ended = false
  let stopTimer
  const runTimer = setTimeout(() => finish(1, timeoutMessage), timeout)
  function stopping() {
    if (ended || stopTimer) return
    clearTimeout(runTimer)
    stopTimer = setTimeout(() => settle('等待关窗或停服超时'), 15000)
  }
  function settle(reason) {
    if (ended) return
    ended = true
    clearTimeout(runTimer)
    clearTimeout(stopTimer)
    const order = ['finish', 'closed', 'waiting', 'server-exit', 'leaving'].map(item => events.indexOf(item))
    const clean = state.servers === 1 && state.serverExit === 0 &&
      order.every((idx, i) => idx >= 0 && (!i || idx > order[i - 1]))
    failure ||= reason
    if (!clean) failure ||= '关窗或停服顺序异常'
    let code = failure ? 1 : outcome.code
    const message = outcome?.code === 1 ? outcome.message : failure || outcome.message
    try {
      report({ ...state, code, message })
    } catch (error) {
      code = 1
      console.error('[desktop-e2e] 写入退出证据失败', error.message)
    }
    process.exitCode = code
    nativeExit(code)
  }
  function finish(code, message) {
    if (ended || outcome) return
    outcome = { code: Number.isInteger(code) ? code : 1, message }
    events.push('finish')
    stopping()
    quitWindows(app, BrowserWindow, () => { failure ||= '结束走查时仍有未保存的正文' })
  }
  const fork = utilityProcess.fork.bind(utilityProcess)
  utilityProcess.fork = (entry, args, options) => {
    if (options?.serviceName !== 'ai-novel-server') return fork(entry, args, options)
    if (options.env?.AI_NOVEL_USER_DATA !== data || options.env?.AI_NOVEL_PORT !== '0') {
      throw Error('本地服务未使用走查隔离目录或随机端口')
    }
    const child = fork(entry, args, options)
    state.servers++
    child.once('exit', code => {
      events.push('server-exit')
      state.serverExit = code
      if (!outcome) {
        failure ||= '本地服务意外提前退出'
        stopping()
      }
    })
    return child
  }
  app.on('browser-window-created', (_, win) => {
    win.once('closed', () => {
      events.push('closed')
      if (!outcome) {
        failure ||= '窗口意外提前关闭'
        stopping()
      }
    })
  })
  app.on('before-quit', () => events.push('before-quit'))
  app.exit = () => settle('主进程直接退出')
  function loadMain(load) {
    const earlyQuit = () => settle('加载主进程时提前退出')
    app.on('will-quit', earlyQuit)
    try {
      load()
    } catch (error) {
      settle('加载主进程失败 ' + error.message)
    } finally {
      // 主进程已同步注册停服监听，此后在它之后读取 defaultPrevented。
      app.removeListener('will-quit', earlyQuit)
      app.on('will-quit', event => {
        if (ended) return
        if (event.defaultPrevented) {
          events.push('waiting')
          stopping()
          return
        }
        events.push('leaving')
        settle()
      })
    }
  }
  return { state, finish, loadMain }
}

module.exports = { finishDesktop, watchDesktopExit }
