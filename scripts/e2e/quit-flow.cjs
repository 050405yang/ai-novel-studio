// 独立数据、无真实模型。E2E_PACKAGED=1 使用解包产物。
// E2E_QUIT_PROBE=fail 在所有断言通过后故意返回 7，供外层验证非零退出码不会被覆盖。
const { app, BrowserWindow, Menu, utilityProcess } = require('electron')
const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const { seed, installDraftProbe } = require('./draft-guard-fixture.cjs')
const { watchDesktopExit } = require('./finish-desktop.cjs')

const root = join(__dirname, '../..')
const packaged = process.env.E2E_PACKAGED === '1'
const probe = process.env.E2E_QUIT_PROBE === 'fail'
mkdirSync(join(root, 'release'), { recursive: true })
const data = mkdtempSync(join(root, 'release/quit-flow-'))
app.setPath('userData', data)
app.setPath('sessionData', data)
for (const key of ['ELECTRON_RENDERER_URL', 'PORTABLE_EXECUTABLE_DIR', 'AI_NOVEL_ALLOW_PLAINTEXT', 'AI_NOVEL_RESTORE_SOURCE', 'AI_NOVEL_RESTORE_OUTPUT']) {
  delete process.env[key]
}
process.env.AI_NOVEL_PORT = '0'
process.env.AI_NOVEL_USER_DATA = data
BrowserWindow.prototype.show = function () {}
const steps = []
let started = false
let phase = '启动'
const { state, finish, loadMain } = watchDesktopExit({
  app, BrowserWindow, utilityProcess, data,
  timeout: 120000, timeoutMessage: '真实关窗走查超时',
  report(result) {
    const summary = { ...result, phase, data, packaged, probe, steps }
    writeFileSync(join(data, 'evidence.json'), JSON.stringify(summary, null, 2), 'utf8')
    console.log(JSON.stringify(summary))
  }
})
const { events } = state

async function run(win) {
  const wc = win.webContents
  wc.setBackgroundThrottling(false)
  const js = expr => wc.executeJavaScript(expr, true)
  const q = JSON.stringify
  const el = selector => 'document.querySelector(' + q(selector) + ')'
  const editor = el('.chapter-editor-surface .cm-content')
  const status = el('.chapter-save-status') + '?.textContent.trim()'
  const wait = async (test, label, timeout = 12000) => {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      if (await (typeof test === 'string' ? js(test) : test())) return
      await delay(75)
    }
    throw Error('等待超时 · ' + label)
  }
  const press = label => wait('(() => {const b=[...document.querySelectorAll("button")].find(x=>' +
    'x.getClientRects().length && !x.disabled && x.textContent.includes(' + q(label) + '));' +
    'if(!b)return false;b.click();return true})()', label)
  const type = async text => {
    await js(editor + '.focus()')
    await wait('document.activeElement === ' + editor, '正文焦点')
    await wc.insertText(text)
    await wait(editor + '?.textContent.includes(' + q(text) + ')', text)
    return js(editor + '.textContent')
  }
  const save = async () => {
    const handled = await js('!document.activeElement.dispatchEvent(new KeyboardEvent("keydown",' +
      '{key:"s",code:"KeyS",ctrlKey:true,bubbles:true,cancelable:true}))')
    assert.equal(handled, true, '编辑器未接住 Ctrl+S')
  }
  const config = '(async()=>{const ns=window.novelStudio; const base=await ns?.getServerUrl();' +
    'return base && ns?.serverToken ? {base,token:ns.serverToken} : null})()'
  await wait(config, '本地服务', 30000)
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
  await press('下一步')
  await press('先跳过')
  await wait('document.body.innerText.includes("我的书架")', '书架')
  const { a, b } = await seed(api)
  await js('(' + installDraftProbe.toString() + ')(' + q(base) + ',' + q([a, b]) + ')')
  await js('location.hash=' + q(a.route + '/chapters'))
  await wait(editor + '?.textContent === ' + q(a.content), '初始正文')
  await wait(status + ' === "已保存"', '初始保存状态')
  const menu = Menu.getApplicationMenu()
  const quit = menu.items.flatMap(item => item.submenu?.items ?? []).find(item => item.role === 'quit')
  assert.ok(quit, '找不到退出菜单')
  if (process.platform === 'win32') assert.equal(quit.accelerator, 'Alt+F4')

  const closeWindow = () => win.close()
  const quitMenu = () => quit.click(quit, win, {})
  async function rejectClose(close, draft, persisted) {
    assert.equal(await js('navigator.userActivation.hasBeenActive'), true, '页面尚无用户交互')
    const before = events.length
    let prevented = false
    wc.once('will-prevent-unload', () => { prevented = true; events.push('blocked') })
    close()
    await wait(() => prevented, '真实窗口拒绝关闭')
    assert.deepEqual(events.slice(before), close === quitMenu ? ['before-quit', 'blocked'] : ['blocked'])
    assert.equal(win.isDestroyed(), false)
    assert.equal(state.serverExit, undefined)
    assert.equal(state.servers, 1)
    assert.equal(await js(editor + '.textContent'), draft)
    assert.equal(await a.read(), persisted)
    assert.equal((await js(config))?.base, base)
    await wait('document.body.textContent.includes("正文尚未保存，已留在当前页")', '保稿提示', 1500)
  }
  async function complete(name, after) {
    assert.equal(await js(editor + '.textContent'), after)
    assert.equal(await a.read(), after)
    assert.equal(await b.read(), b.content)
    a.content = after
    events.push('saved')
    steps.push(name)
    // 上次的成功提示定时清理后再验证下一次关窗提醒。
    await wait('!document.body.textContent.includes("正文尚未保存，已留在当前页")', '提示恢复')
  }
  async function check(name, close, mark, extra) {
    phase = name
    await js('window.__draftProbe.set("offline")')
    const draft = await type(mark)
    await save()
    await wait(status + ' === "保存失败"', '注入断网')
    await rejectClose(close, draft, a.content)
    const after = await type(extra)
    assert.notEqual(after, draft)
    await js('window.__draftProbe.set("online")')
    await save()
    await wait(status + ' === "已保存"', '关闭被取消后继续保存')
    await complete(name, after)
  }
  await check('关闭窗口被拒后继续写', closeWindow, '门外有人。', '他敲了三声。')
  await check('退出菜单被拒后继续写', quitMenu, '她没有应声。', '敲门声又响了。')
  assert.equal(events.filter(v => v === 'before-quit').length, 1, '菜单没有调用退出流程')
  await require('./quit-pending.cjs')({
    js, wait, editor, status, type, save, api, a, base, closeWindow, quitMenu, rejectClose, complete,
    begin: name => { phase = name }
  })
  assert.equal(events.filter(v => v === 'before-quit').length, 3, '挂起期间退出菜单未完成两次真实退出尝试')
  await js('window.__draftProbe.restore()')
  phase = '保存后退出'
  finish(probe ? 7 : 0, probe ? '故意返回 7 检验退出码' : '保存后退出')
}

app.on('browser-window-created', (_, win) => {
  win.webContents.once('did-finish-load', () => {
    if (started) return
    started = true
    run(win).catch(error => finish(1, error.message))
  })
})
loadMain(() => require(packaged ? join(root, 'release/win-unpacked/resources/app.asar/out/main/index.js') : join(root, 'out/main/index.js')))
