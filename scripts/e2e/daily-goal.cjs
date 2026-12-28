// 使用打包资源、独立库和真实编辑器输入验收每日目标。
const { app, BrowserWindow, utilityProcess } = require('electron')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { readFileSync: readArchive } = require('original-fs')
const { join } = require('node:path')
const { watchDesktopExit } = require('./finish-desktop.cjs')

const release = join(__dirname, '../../release')
const bundle = join(release, 'win-unpacked/resources/app.asar')
const digest = () => createHash('sha256').update(readArchive(bundle)).digest('hex')
const run = mkdtempSync(join(release, 'daily-goal-'))
const data = join(run, 'data')
for (const [name, dir] of Object.entries({ appData: 'roaming', userData: 'data', sessionData: 'session', crashDumps: 'crashes', temp: 'temp' })) {
  const path = join(run, dir)
  mkdirSync(path)
  app.setPath(name, path)
}
app.setAppLogsPath(join(run, 'logs'))
delete process.env.ELECTRON_RENDERER_URL
delete process.env.PORTABLE_EXECUTABLE_DIR
delete process.env.AI_NOVEL_ALLOW_PLAINTEXT
BrowserWindow.prototype.show = function () {}

const steps = []
const consoleErrors = []
let blocked = 0
let captured = false
let started = false
let pauseSave = false
let resumeSave
let observedSaves = 0
const asarSha256 = digest()
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const { finish, loadMain } = watchDesktopExit({
  app, BrowserWindow, utilityProcess, data, timeout: 120000, timeoutMessage: '每日目标桌面走查超时',
  report(exit) {
    const result = { ...exit, run, data, asarSha256, packaged: true, steps, consoleErrors, blocked, captured }
    writeFileSync(join(run, 'evidence.json'), JSON.stringify(result, null, 2))
    console.log(JSON.stringify(result))
  }
})

app.on('browser-window-created', (_, win) => {
  const wc = win.webContents
  wc.setBackgroundThrottling(false)
  wc.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, done) => {
    const url = new URL(details.url)
    const cancel = url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || !url.pathname.startsWith('/api/')
    if (cancel) blocked++
    if (!cancel && details.method === 'PATCH' && /\/chapters\/\d+$/.test(url.pathname)) {
      observedSaves++
      if (pauseSave) {
        pauseSave = false
        resumeSave = () => done({ cancel: false })
        return
      }
    }
    done({ cancel })
  })
  wc.on('console-message', (_, details) => {
    if (details?.level === 'error') consoleErrors.push(String(details.message).slice(0, 300))
  })
  wc.on('did-finish-load', async () => {
    if (started) return
    started = true
    const js = (fn, ...args) => wc.executeJavaScript('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')')
    const until = async (label, check) => {
      for (let i = 0; i < 80; i++) {
        const value = await check()
        if (value) return value
        await delay(150)
      }
      throw Error('超时等待' + label)
    }
    const click = (selector, label) => js((selector, label) => {
      const button = [...document.querySelectorAll(selector)].find(el => el.textContent === label)
      if (!button || button.disabled || !button.offsetWidth) throw Error('按钮不可用 ' + label)
      button.click()
    }, selector, label)
    const route = path => js(path => { location.hash = '#' + path }, path)
    const cardButton = label => click('.daily-goal button', label)
    const buttonExists = label => js(label => [...document.querySelectorAll('.daily-goal button')].some(el => el.textContent === label && !el.disabled), label)
    const goStats = async (id, title) => {
      await route(`/novels/${id}/stats`)
      await until('对应书的统计页', () => js(title => Boolean(
        document.querySelector('h1')?.textContent.includes(title) && document.querySelector('.daily-goal')
      ), title))
    }
    const key = keyCode => {
      wc.sendInputEvent({ type: 'keyDown', keyCode })
      // Electron 注入的按下和抬起不产生回车字符，表单的原生提交需要这一事件。
      if (keyCode === 'Return') wc.sendInputEvent({ type: 'char', keyCode: '\r' })
      wc.sendInputEvent({ type: 'keyUp', keyCode })
    }
    const edit = async text => {
      await js(() => document.querySelector('.cm-content').focus())
      await wc.insertText(text)
      await until('编辑器未保存状态', () => js(() => document.querySelector('.chapter-save-status')?.textContent === '未保存'))
      await click('.chapter-toolbar button', '保存')
      await until('编辑器已保存状态', () => js(() => document.querySelector('.chapter-save-status')?.textContent === '已保存'))
    }
    try {
      const config = await until('独立服务就绪', async () => {
        const value = await js(async () => ({ base: await window.novelStudio?.getServerUrl(), token: window.novelStudio?.serverToken }))
        return value.base && value.token && value
      })
      assert.match(config.base, /^http:\/\/127\.0\.0\.1:\d+\/api\/?$/)
      const api = async (path, method = 'GET', body) => {
        const response = await fetch(config.base.replace(/\/$/, '') + path, {
          method, headers: { 'Content-Type': 'application/json', 'X-App-Token': config.token },
          body: body && JSON.stringify(body), signal: AbortSignal.timeout(6000)
        })
        assert.ok(response.ok, `${method} ${path} HTTP ${response.status}`)
        return response.json()
      }
      assert.equal((await api('/health')).dbVersion, 43)
      await api('/settings/providers', 'POST', { name: '隔离界面走查', baseUrl: 'http://127.0.0.1:1', apiKey: 'ui-test-not-a-real-key' })
      const first = await api('/novels', 'POST', { title: '合成样书甲', inspiration: '每日目标走查' })
      const second = await api('/novels', 'POST', { title: '合成样书乙', inspiration: '验证目标按书隔离' })
      const chapter = await api(`/novels/${first.id}/chapters`, 'POST', { title: '山风初起' })
      // 重新取首启状态，随后各页切换保留缓存，以便走查保存后的统计刷新。
      await js(id => { history.replaceState(history.state, '', `#/novels/${id}/stats`); location.reload() }, first.id)
      await until('默认关闭的目标卡', () => buttonExists('设置每日目标'))
      assert.equal((await api(`/novels/${first.id}/stats`)).dailyGoal.target, null)
      steps.push('新书默认关闭')

      await cardButton('设置每日目标')
      await until('目标输入框取焦', () => js(() => document.activeElement === document.querySelector('.daily-goal input')))
      await wc.insertText('0')
      await until('输入零目标', () => js(() => document.querySelector('.daily-goal input')?.value === '0'))
      key('Return')
      await until('零目标提示', () => js(() => document.querySelector('.daily-goal [role=alert]')?.textContent.includes('大于 0')))
      key('Escape')
      await until('取消后回到设置按钮', () => js(() => document.activeElement?.textContent === '设置每日目标'))
      await cardButton('设置每日目标')
      await until('新的目标输入框取焦', () => js(() => document.activeElement === document.querySelector('.daily-goal input')))
      await wc.insertText('3')
      key('Return')
      await until('目标 3 保存成功', () => js(() => document.querySelector('.daily-goal [role=progressbar]')?.getAttribute('aria-valuemax') === '3'))
      assert.equal((await api(`/novels/${first.id}/stats`)).dailyGoal.target, 3)
      steps.push('键盘操作与非法目标校验')

      await route(`/novels/${first.id}/chapters`)
      await until('章节编辑器可写', () => js(() => document.querySelector('.cm-content')?.getAttribute('contenteditable') === 'true'))
      await edit('春风入夜。')
      const saved = await api(`/novels/${first.id}/chapters/${chapter.id}`)
      assert.equal(saved.chapter.content, '春风入夜。')
      const after = (await api(`/novels/${first.id}/stats`)).dailyGoal
      assert.equal(after.todayWords, 4)
      assert.equal(after.streak, 1)
      await goStats(first.id, '合成样书甲')
      await until('实际保存刷新目标', () => js(() => document.querySelector('.daily-goal-status')?.textContent.includes('超出 1 字')))
      assert.equal(await js(() => document.querySelector('.daily-goal-track')?.getAttribute('aria-valuenow')), '3')
      steps.push('真实编辑与保存，返回统计显示新增 4 字和连续达标 1 天')

      win.setMinimumSize(600, 500)
      win.setSize(680, 800)
      await until('窄窗口生效', () => js(() => innerWidth <= 680))
      assert.ok(await js(() => {
        const card = document.querySelector('.daily-goal')
        return card.getBoundingClientRect().right <= innerWidth && card.scrollWidth <= card.clientWidth + 1
      }))
      steps.push('窄窗口无横向溢出，超额进度条仍有效')

      await goStats(second.id, '合成样书乙')
      await until('另一本书关闭', () => buttonExists('设置每日目标'))
      assert.equal((await api(`/novels/${second.id}/stats`)).dailyGoal.target, null)
      await goStats(first.id, '合成样书甲')
      await cardButton('关闭目标')
      await until('关闭后隐藏进度', () => buttonExists('设置每日目标'))
      await cardButton('设置每日目标')
      await until('重开时输入框取焦', () => js(() => document.activeElement === document.querySelector('.daily-goal input')))
      await wc.insertText('5')
      key('Return')
      await until('重开保留新增 4 字', () => js(() => document.querySelector('.daily-goal-status')?.textContent === '还差 1 字'))
      const reopened = (await api(`/novels/${first.id}/stats`)).dailyGoal
      assert.equal(reopened.todayWords, 4)
      assert.equal(reopened.target, 5)
      steps.push('目标按书隔离，关闭后重开保留历史')

      const { captureWithRetry } = require('./capture.cjs')
      const shot = await captureWithRetry(() => wc.capturePage(undefined, { stayHidden: true, stayAwake: true }))
      writeFileSync(join(run, 'narrow.png'), shot.image.toPNG())
      captured = true

      // 只延迟本地请求，不替换保存回执。验证侧栏入口在服务响应前不会提前跳转。
      win.setSize(1240, 820)
      await route(`/novels/${first.id}/chapters`)
      await until('重新进入正文', () => js(() => document.querySelector('.cm-content')?.textContent.includes('春风入夜。')))
      await js(() => document.querySelector('.cm-content').focus())
      await wc.insertText('霜')
      await until('新字尚未保存', () => js(() => document.querySelector('.chapter-save-status')?.textContent === '未保存'))
      const beforeLeave = observedSaves
      pauseSave = true
      try {
        await click('.nav-item', '写作统计')
        await until('正在保存并提示去向', () => resumeSave && js(() =>
          location.hash.includes('/chapters') && document.querySelector('.statusbar')?.textContent.includes('正文保存后将打开写作统计')))
        assert.equal((await api(`/novels/${first.id}/stats`)).dailyGoal.todayWords, 4)
      } finally {
        pauseSave = false
        resumeSave?.()
        resumeSave = undefined
      }
      await until('保存后自动跳转且达标', () => js(() =>
        location.hash.endsWith('/stats') && document.querySelector('.daily-goal-track')?.getAttribute('aria-valuenow') === '5'))
      assert.equal(observedSaves, beforeLeave + 1)
      const finalDraft = (await api(`/novels/${first.id}/chapters/${chapter.id}`)).chapter.content
      assert.ok(finalDraft.includes('霜') && finalDraft.replace('霜', '') === '春风入夜。')
      assert.equal((await api(`/novels/${first.id}/stats`)).dailyGoal.todayWords, 5)
      steps.push('侧栏写作统计等待真实保存，只发一笔，进度从 4 变为 5')
      assert.equal(blocked, 0)
      assert.deepEqual(consoleErrors, [])
      assert.equal(digest(), asarSha256)
      steps.push('包哈希一致，零外部请求，渲染无错误')
      finish(0, '每日目标打包态走查通过')
    } catch (error) { finish(1, String(error.message).slice(0, 600)) }
  })
})
loadMain(() => require(join(bundle, 'out/main/index.js')))
