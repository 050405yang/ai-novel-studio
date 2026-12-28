'use strict'
const { app, BrowserWindow } = require('electron')
const { join } = require('node:path')
const { readFileSync, writeFileSync } = require('node:fs')
const { randomUUID } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const assert = require('node:assert/strict')
const { D186_ROOT: root, D186_RUN: run, D186_ENTRY: entry } = process.env
const { captureWithRetry } = require(join(root, 'scripts/e2e/capture.cjs'))
const { loopback } = require(join(root, 'scripts/e2e/settle-fixture.cjs'))
const cards = JSON.parse(readFileSync(join(run, 'cards.json'), 'utf8'))
for (const [name, dir] of Object.entries({ appData: 'roaming', userData: 'data', sessionData: 'session', crashDumps: 'crashes', temp: 'temp' })) app.setPath(name, join(run, dir))
app.setAppLogsPath(join(run, 'logs'))
BrowserWindow.prototype.show = function () {}
const report = { code: 1, entry, chapterWrites: 0, steps: [], screenshots: [], diagnosticRequests: [], blockedRequests: 0, consoleErrors: 0 }
const flush = () => writeFileSync(join(run, 'desktop.json'), JSON.stringify(report, null, 2), 'utf8')
let mock
let debuggerDriver
let started = false
let finished = false
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const timeout = setTimeout(() => finish(1, Error('D186 超过 120 秒')), 120000)
function finish(code, error) {
  if (finished) return
  finished = true
  clearTimeout(timeout)
  mock?.close()
  if (debuggerDriver?.isAttached()) debuggerDriver.detach()
  report.code = code
  if (error) report.error = String(error?.message || error).slice(0, 600)
  flush()
  app.once('will-quit', () => { process.exitCode = code; app.exit(code) })
  app.quit()
}
const step = async (name, task) => {
  const item = { name, ok: false }
  const t0 = Date.now()
  report.steps.push(item)
  flush()
  try {
    item.result = await task()
    item.ok = true
    return item.result
  } finally { item.ms = Date.now() - t0; flush() }
}
flush()
app.on('browser-window-created', (_, win) => {
  const wc = win.webContents
  wc.setBackgroundThrottling(false)
  wc.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (d, done) => {
    const u = new URL(d.url)
    const cancel = u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || !u.port || !u.pathname.startsWith('/api/')
    if (cancel) report.blockedRequests++
    if (!u.searchParams.has('d186Fixture') && /^\/api\/novels\/\d+\/chapters(?:\/\d+)?\/?$/.test(u.pathname) &&
        ['POST', 'PUT', 'PATCH', 'DELETE'].includes(d.method)) report.chapterWrites++
    done({ cancel })
  })
  wc.session.webRequest.onCompleted({ urls: ['http://127.0.0.1/*'] }, d => {
    const u = new URL(d.url)
    if (d.method === 'GET' && /\/golden-three$/.test(u.pathname) && !u.searchParams.has('d186Fixture')) {
      report.diagnosticRequests.push({ conflict: u.searchParams.get('expectConflict'), power: u.searchParams.get('expectPower'), status: d.statusCode })
    }
  })
  wc.on('console-message', (_, details) => { if (details?.level === 'error' || details === 3) report.consoleErrors++ })
  wc.on('render-process-gone', () => { if (!finished) finish(1, Error('渲染进程提前结束')) })
  wc.on('did-finish-load', async () => {
    if (started) return
    started = true
    const js = (fn, ...args) => wc.executeJavaScript('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')')
    const until = async (name, condition, max = 15000) => {
      const t0 = Date.now()
      while (Date.now() - t0 < max) {
        const value = await condition()
        if (value) return value
        await delay(80)
      }
      throw Error('超时等待 ' + name)
    }
    const visible = name => js(id => Boolean(document.querySelector('[data-testid="' + id + '"]')?.offsetWidth), name)
    const show = name => until(name, () => visible(name))
    const click = async name => {
      await show(name)
      await js(id => {
        const el = document.querySelector('[data-testid="' + id + '"]')
        if (el.disabled) throw Error('按钮不可用 ' + id)
        el.scrollIntoView({ block: 'center', behavior: 'instant' })
        const rect = el.getBoundingClientRect()
        if (!el.contains(document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2))) {
          throw Error('控件被遮挡 ' + id)
        }
        el.click()
      }, name)
    }
    const shot = async (name, focus) => {
      if (focus) await js(id => document.querySelector('[data-testid="' + id + '"]')?.scrollIntoView({ block: 'center', behavior: 'instant' }), focus)
      await js(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))
      await delay(200)
      const { image, attempts } = await captureWithRetry(() => wc.capturePage(undefined, { stayHidden: true, stayAwake: true }))
      const png = image.toPNG()
      writeFileSync(join(run, name + '.png'), png)
      report.screenshots.push({ name, attempts, width: png.readUInt32BE(16), height: png.readUInt32BE(20) })
    }
    const api = (path, method = 'GET', body) => js(async (path, method, body) => {
      const base = await window.novelStudio.getServerUrl()
      const allowed = /^\/novels(?:\/|$)/.test(path) ||
        (method === 'POST' && path === '/settings/providers') ||
        (method === 'PUT' && path === '/settings/model-routes/prose') ||
        (method === 'GET' && path === '/settings/model-routes')
      if (!/^http:\/\/127\.0\.0\.1:\d+\/api$/.test(base) || !allowed) throw Error('非本地测试地址')
      const url = new URL(base + path)
      url.searchParams.set('d186Fixture', '1')
      const res = await fetch(url, {
        method, redirect: 'error', headers: { 'Content-Type': 'application/json', 'X-App-Token': window.novelStudio.serverToken },
        body: body ? JSON.stringify(body) : undefined
      })
      if (!res.ok) throw Error(path + ' HTTP ' + res.status)
      return res.json()
    }, path, method, body)
    try {
      win.setMinimumSize(900, 600)
      win.setSize(1500, 960)
      await step('无模型配置进入书架', async () => {
        await until('应用引导', () => js(() => document.body.textContent.includes('欢迎使用 AI 小说创作工作台')))
        await js(() => Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('下一步'))?.click())
        await until('先跳过', () => js(() => {
          const b = Array.from(document.querySelectorAll('button')).find(b => b.offsetWidth && b.textContent.includes('先跳过'))
          if (!b) return false
          b.click()
          return true
        }))
        await until('我的书架', () => js(() => document.body.textContent.includes('我的书架')))
        await until('本地服务', () => js(async () => Boolean(window.novelStudio?.serverToken && await window.novelStudio.getServerUrl())))
        assert.equal(app.getPath('userData'), join(run, 'data'))
        return { isolated: true }
      })
      await step('本机模拟路由', async () => {
        mock = await loopback()
        assert.match(mock.baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/)
        const provider = await api('/settings/providers', 'POST', {
          name: 'D186 本机模拟', baseUrl: mock.baseUrl, apiKey: 'd186-isolated-fixture', isCustom: true
        })
        const model = 'd186-loopback'
        await api('/settings/model-routes/prose', 'PUT', { providerId: provider.id, model, fallback: [] })
        const route = (await api('/settings/model-routes')).routes.find(item => item.taskType === 'prose')
        assert.equal(route?.providerId, provider.id)
        assert.equal(route?.model, model)
        assert.deepEqual(route?.fallback, [])
        return { loopback: true, model, fallback: false }
      })
      const text = '早呀！小满把窗帘系在铜钩上，打算照例坐在窗边喝茶。每天早上，她总先在值班表上签到，再给来借书的孩子们备好一叠空白书签。\n\n' +
        '信箱旁的桂花树还留着些水珠。她把圆凳挪到树荫下，从纸袋里挑出一张米色的便签，沿着桌角仔细折成一只小船。\n\n' +
        '等太阳越过街口的屋檐，她又在船舷画了两颗星星，用浅蓝色的墨水写下今天的日期。屋里的人陆续来了，大家围坐在一起，轻声念着昨天摘抄的散文。'
      assert(text.replace(/\s/g, '').length > 120)
      const samples = []
      async function seed(path, title, text) {
        const chapter = await api(path + '/chapters', 'POST', { title })
        await api(path + '/chapters/' + chapter.id, 'PATCH', {
          content: text, expectedContent: '', operationId: randomUUID(), status: 'written'
        })
        samples.push({ id: chapter.id, title, text })
        return { chapterId: chapter.id, chars: text.replace(/\s/g, '').length }
      }
      const { novelId } = await step('写入原创安静样章', async () => {
        const novel = await api('/novels', 'POST', { title: '街角信箱', inspiration: '仅供本次隔离验收的样书' })
        const path = '/novels/' + novel.id
        await api(path + '/settle/settings', 'PUT', { autoSettle: false })
        return { novelId: novel.id, ...await seed(path, '第一章 桂花树下', text) }
      })
      function snapshot() {
        const db = new DatabaseSync(join(run, 'data', 'ai-novel-studio.db'), { readOnly: true, timeout: 5000 })
        try {
          const rows = db.prepare('SELECT id, title, content FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
          assert.equal(rows.length, samples.length)
          rows.forEach((row, i) => {
            const s = samples[i]
            assert(row.id === s.id && row.title === s.title && row.content === s.text, '样章标题或正文变化 ' + s.id)
          })
          const versions = db.prepare('SELECT id, chapter_id, content FROM chapter_version ORDER BY id').all()
          const usage = db.prepare('SELECT count(*) AS n FROM usage_log').get().n
          return { versions, usage }
        } finally { db.close() }
      }
      const basePath = '/novels/' + novelId
      const prior = snapshot()
      await step('进入写作统计', async () => {
        await js(route => { location.hash = route }, basePath + '/stats')
        await show('golden-three-panel')
        await show('golden-three-summary')
        await show('golden-conflict')
        await shot('01-statistics', 'golden-three-panel')
        return { controls: true }
      })
      debuggerDriver = wc.debugger
      const keyboard = await require('./keyboard.cjs')({ wc, js, wait: until })
      const ctx = { win, js, wait: until, show, visible, click, api, shot, delay, basePath, cards, step, report, keyboard }
      const practice = await require('./matrix.cjs')(ctx)
      let baseline
      await step('新建另一章并记录版本', async () => {
        assert.deepEqual(snapshot(), prior, '统计练习影响了第一章版本或模型用量')
        const second = await seed(basePath, '第二章 一封蓝信',
          '阿青推开木门。风里有一股松针的气味。\n\n小满从书架的第二层取出一封蓝信，信封压着一道清晰的折痕。')
        baseline = snapshot()
        return { ...second, versions: baseline.versions.length }
      })
      await require('./workspace.cjs')({ ...ctx, samples, practice })
      await step('复读临时库与调用记录', async () => {
        const { versions, usage } = snapshot()
        assert.deepEqual(versions, baseline.versions, '版本记录发生变化')
        assert.equal(usage, 0, '出现模型用量')
        assert.equal(mock.requests.length, 0, '练习请求了模型')
        assert.equal(report.chapterWrites, 0, '出现非预置的章节写请求')
        assert.equal(report.consoleErrors, 0, '渲染进程有错误')
        assert.equal(report.blockedRequests, 0, '发现外部请求')
        return { unchanged: true, chapters: samples.length, versionsUnchanged: true, usage, mockRequests: mock.requests.length }
      })
      finish(0)
    } catch (error) {
      try { await shot('99-error') } catch {}
      finish(1, error)
    }
  })
})
require(entry)
