// 打包走查用 E2E_PACKAGED=1。每次新建空书架，仅测试设置页恢复警告和取消，不执行恢复。
// 使用真实渲染页、路由、编辑器及本地服务。快捷键通过 DOM 键盘事件触发，保存故障见 fixture。
const { app, BrowserWindow, dialog, utilityProcess } = require('electron')
const { watchDesktopExit } = require('./finish-desktop.cjs')
const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const { captureWithRetry } = require('./capture.cjs')
const { seed, installDraftProbe } = require('./draft-guard-fixture.cjs')

const root = join(__dirname, '../..')
const packaged = process.env.E2E_PACKAGED === '1'
mkdirSync(join(root, 'release'), { recursive: true })
const data = mkdtempSync(join(root, 'release/draft-guard-'))
app.setPath('userData', data)
app.setPath('sessionData', data)
for (const key of ['ELECTRON_RENDERER_URL', 'PORTABLE_EXECUTABLE_DIR', 'AI_NOVEL_ALLOW_PLAINTEXT', 'AI_NOVEL_RESTORE_SOURCE', 'AI_NOVEL_RESTORE_OUTPUT']) {
  delete process.env[key]
}
process.env.AI_NOVEL_PORT = '0'
process.env.AI_NOVEL_USER_DATA = data
BrowserWindow.prototype.show = function () {}
let pickers = 0
dialog.showOpenDialog = async () => { pickers++; return { canceled: true, filePaths: [] } }
dialog.showOpenDialogSync = () => { pickers++; return undefined }
const steps = []
let trace = []
let errors = 0
let started = false
let phase = '启动'
const { finish, loadMain } = watchDesktopExit({
  app, BrowserWindow, utilityProcess, data,
  timeout: 180000, timeoutMessage: '走查超时',
  report(result) {
    const summary = { ...result, phase, data, packaged, steps, trace, pickers, errors }
    writeFileSync(join(data, 'evidence.json'), JSON.stringify(summary, null, 2), 'utf8')
    console.log(JSON.stringify({ ...result, phase, data, steps: steps.length, errors }))
  }
})

async function run(win) {
  const wc = win.webContents
  wc.setBackgroundThrottling(false)
  win.setSize(1500, 960)
  const js = expr => wc.executeJavaScript(expr)
  const q = JSON.stringify
  const el = selector => 'document.querySelector(' + q(selector) + ')'
  const editor = el('.chapter-editor-surface .cm-content')
  const status = el('.chapter-save-status') + '?.textContent.trim()'
  const dialogBox = el('dialog[data-backup-restore]:modal')
  const preview = el('[aria-label="导出预览"] .prose')
  const command = el('.command-input')
  const events = 'window.__draftProbe.events'
  const mode = value => js('window.__draftProbe.set(' + q(value) + ')')
  const release = () => js('window.__draftProbe.release()')
  const guarded = () => js('!window.dispatchEvent(new Event("beforeunload", {cancelable:true}))')
  const matches = value => 'location.hash.split("?")[0] === ' + q('#' + value)
  const wait = async (expr, label, timeout = 15000) => {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      if (await js(expr)) return
      await delay(85)
    }
    throw Error('等待超时 · ' + label)
  }
  const state = value => wait(status + ' === ' + q(value), value)
  const contents = () => js(editor + '?.textContent')
  const checkEditor = async book => {
    await wait(matches(book.route + '/chapters'), '章节路由')
    await wait(el('.chapter-toolbar-title button') + '?.textContent.trim() === ' + q(book.chapter), book.chapter)
    await wait(editor + '?.textContent === ' + q(book.content), '正确的原稿')
    await state('已保存')
    assert.equal(await guarded(), false)
  }
  const type = async mark => {
    await js(editor + '.focus()')
    await wait('document.activeElement === ' + editor, '正文焦点')
    await wc.insertText(mark)
    await wait(editor + '?.textContent.includes(' + q(mark) + ')', mark)
    assert.equal(await guarded(), true, '编辑或在途保存应受关闭保护')
    return contents()
  }
  const press = (selector, label, partial = false) => wait('(() => {' +
    'const b=[...document.querySelectorAll(' + q(selector) + ')].find(x => x.getClientRects().length && !x.disabled && ' +
    (partial ? 'x.textContent.includes(' + q(label) + ')' : 'x.textContent.trim()===' + q(label)) + ');' +
    'if (!b) return false; b.scrollIntoView({block:"center",behavior:"instant"}); const r=b.getBoundingClientRect();' +
    'if(!b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)))return false;' +
    'b.click(); return true})()', label)
  const key = (key, ctrlKey = false) => js('!document.activeElement.dispatchEvent(new KeyboardEvent("keydown",' +
    q({ key, ctrlKey, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, bubbles: true, cancelable: true }) + '))')
  const selectBook = async title => {
    await key('k', true)
    await wait(command + ' && document.activeElement === ' + command, '命令面板焦点')
    await wc.insertText(title)
    await wait(el('.command-result-label') + '?.textContent.trim() === ' + q(title), '命令面板检索第二本书')
    await key('Enter')
    await wait('!' + command, '命令面板关闭')
  }
  const openExport = async () => {
    await press('.chapter-export summary', '导出')
    await press('.chapter-export-menu button', 'TXT')
  }
  const held = async count => {
    await wait(events + '.filter(e=>e.type==="hold").length === ' + count, '请求进入等待')
    await state('保存中…')
    assert.equal(await guarded(), true)
  }
  const shot = async name => {
    await delay(180)
    const { image } = await captureWithRetry(() => wc.capturePage(undefined, { stayHidden: true, stayAwake: true }))
    writeFileSync(join(data, name + '.png'), image.toPNG())
  }
  const step = async (name, fn) => {
    phase = name
    const start = Date.now()
    await fn()
    trace = await js('window.__draftProbe?.events ?? []')
    steps.push({ name, ok: true, ms: Date.now() - start, events: trace.length })
  }

  try {
    const config = '(async()=>{const ns=window.novelStudio; const base=await ns?.getServerUrl();' +
      'return base && ns?.serverToken ? {base,token:ns.serverToken} : null})()'
    await wait(config, '本机服务', 30000)
    const { base, token } = await js(config)
    assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/api$/)
    assert.equal(app.getPath('userData'), data)
    assert.equal(app.getPath('sessionData'), data)
    const api = async (path, method = 'GET', body) => {
      const response = await fetch(base + path, {
        method, redirect: 'error', headers: { 'Content-Type': 'application/json', 'X-App-Token': token },
        ...(body !== undefined && { body: JSON.stringify(body) })
      })
      if (!response.ok) throw Error(method + ' ' + path + ' HTTP ' + response.status)
      return response.json()
    }
    let a, b
    await step('首启跳过配置，创建两本单章样书', async () => {
      await press('button', '下一步', true)
      await press('button', '先跳过', true)
      await wait('document.body.innerText.includes("我的书架")', '书架')
      const books = await seed(api)
      a = books.a
      b = books.b
      await js('(' + installDraftProbe.toString() + ')(' + q(base) + ',' + q([a, b]) + ')')
      await js('location.hash=' + q(a.route + '/chapters'))
      await checkEditor(a)
    })
    await step('未保存时导出失败，保留编辑器原文且不请求旧预览', async () => {
      await mode('offline')
      a.content = await type('灯一盏盏灭了。')
      await openExport()
      await state('保存失败')
      assert.equal(await js(events + '.some(e=>e.type==="preview")'), false)
      assert.equal(await js('!!' + el('[aria-label="导出预览"]')), false)
      assert.equal(await contents(), a.content)
      assert.notEqual(await a.read(), a.content)
      await shot('01-export-blocked')
    })
    await step('离开去设置受阻，再点重试保存', async () => {
      const n = await js(events + '.length')
      await press('.nav-item', '设置')
      await wait(events + '.length > ' + n, '离开触发补保存')
      await state('保存失败')
      assert.equal(await js(matches(a.route + '/chapters')), true)
      assert.equal(await js('!!' + el('.settings-page')), false)
      assert.equal(await contents(), a.content)
      assert.equal(await guarded(), true)
      await shot('02-stay')
      await mode('online')
      await press('.chapter-toolbar button', '重试保存')
      await checkEditor(a)
      assert.equal(await a.read(), a.content)
    })
    await step('Ctrl+S 已落库但丢回执，重放相同保存编号后继续输入', async () => {
      await mode('lost')
      const sent = await type('巷口传来脚步。')
      assert.equal(await key('s', true), true)
      await state('保存失败')
      assert.equal(await a.read(), sent)
      assert.equal(await guarded(), true)
      await mode('online')
      a.content = await type('门环响了。')
      await key('s', true)
      await checkEditor(a)
      assert.equal(await a.read(), a.content)
      const sentEvents = await js(events + '.filter(e=>e.type!=="reply")')
      const i = sentEvents.findIndex(e => e.type === 'lost')
      assert.ok(i >= 0)
      assert.equal(sentEvents[i + 1].op, sentEvents[i].op, '不确定回执应重放旧操作')
      assert.notEqual(sentEvents.at(-1).op, sentEvents[i].op, '后续输入应使用新操作编号')
      await shot('03-replayed')
    })
    await step('导出检查等待保存，并纳入等待期间的新输入', async () => {
      await mode('hold')
      await type('火星飞入雪里。')
      await openExport()
      await held(1)
      a.content = await type('窗纸上出现人影。')
      assert.equal(await js(events + '.some(e=>e.type==="preview")'), false)
      assert.notEqual(await a.read(), a.content)
      await release()
      await wait(preview + '?.textContent.includes("窗纸上出现人影。")', '预览纳入等待时输入')
      assert.equal(await a.read(), a.content)
      const order = await js(events + '.slice(' + events + '.findIndex(e=>e.type==="hold"))')
      const first = order.findIndex(e => e.type === 'preview')
      assert.ok(first > 0 && order.slice(0, first).filter(e => e.type === 'reply' && e.status === 200).length >= 2)
      await shot('04-export-after-save')
      await press('[aria-label="导出预览"] button[title="关闭"]', '')
      await wait('!' + preview, '预览关闭')
    })
    await step('编辑器失焦保存，命令面板切书等待原章节回执', async () => {
      await mode('hold')
      a.content = await type('风声忽然停住。')
      await selectBook(b.title)
      await held(2)
      assert.equal(await js(matches(a.route + '/chapters')), true)
      assert.notEqual(await a.read(), a.content)
      assert.equal(await b.read(), b.content)
      await shot('05-switch-pending')
      await release()
      await wait(matches(b.route), '进入第二本书')
      assert.equal(await a.read(), a.content)
      await press('.workspace-side-quick button', '章节执行')
      await checkEditor(b)
      assert.equal(await b.read(), b.content)
      await shot('06-switched')
    })
    await step('第二本书离开前保存，不污染第一本书', async () => {
      await mode('hold')
      b.content = await type('有人在对岸挥手。')
      await press('.nav-item', '设置')
      await held(3)
      assert.equal(await js(matches(b.route + '/chapters')), true)
      assert.equal(await contents(), b.content)
      await release()
      await wait(matches('/settings'), '设置')
      await wait('!!' + el('.settings-page'), '设置页面可见')
      assert.equal(await guarded(), false)
      assert.equal(await a.read(), a.content)
      assert.equal(await b.read(), b.content)
    })
    await step('备份恢复提醒、Ctrl+K 阻断和 Esc 取消', async () => {
      await press('.settings-nav button', '外观')
      await press('.settings-main button', '从备份恢复', true)
      await wait('!!' + dialogBox, '原生恢复警告')
      const warning = await js(dialogBox + '.textContent')
      assert.match(warning, /未保存正文会丢失，请先保存/)
      assert.match(warning, /恢复后页面会重新加载/)
      assert.equal(await key('k', true), true)
      await delay(120)
      assert.equal(await js('!!' + command), false)
      await shot('07-restore-warning')
      await key('Escape')
      await wait('!' + dialogBox, '取消恢复')
      await key('k', true)
      await wait(command + ' && document.activeElement === ' + command, '取消后命令面板重新可用')
      await key('Escape')
      await wait('!' + command, '收起命令面板')
      assert.equal(pickers, 0)
      assert.equal(await a.read(), a.content)
      assert.equal(await b.read(), b.content)
    })
    assert.equal(errors, 0, '渲染进程有错误')
    await js('window.__draftProbe.restore()')
    finish(0, '创作保护走查通过')
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    steps.push({ name: phase, ok: false, error: message })
    try {
      trace = await js('window.__draftProbe?.events ?? []')
      await shot('failure')
    } catch { /* 保留首个失败 */ }
    finish(1, message)
  }
}

app.on('browser-window-created', (_, win) => {
  win.webContents.on('console-message', (e, level) => {
    const severity = e.details?.level ?? level?.level ?? level
    if (severity === 'error' || Number(severity) >= 3) errors++
  })
  win.webContents.on('did-finish-load', () => {
    if (started) return
    started = true
    run(win).catch(error => finish(1, error.message))
  })
})
loadMain(() => require(packaged ? join(root, 'release/win-unpacked/resources/app.asar/out/main/index.js') : join(root, 'out/main/index.js')))
