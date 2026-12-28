// 独立 userData、真实 preload/服务与零模型调用的素材页（热点库 / 词料库）界面验收。
// 打包态：E2E_PACKAGED=1 时加载 release/win-unpacked/resources/app.asar 的 main。
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { captureWithRetry } = require('./capture.cjs')
const root = join(__dirname, '../..')
const data = mkdtempSync(join(root, 'release/pages-ui-'))
app.setPath('userData', data)
app.setPath('sessionData', data)
delete process.env.ELECTRON_RENDERER_URL
delete process.env.PORTABLE_EXECUTABLE_DIR
delete process.env.AI_NOVEL_ALLOW_PLAINTEXT
BrowserWindow.prototype.show = function () {}
let started = false
const checks = []
const timer = setTimeout(() => finish(1, 'timeout'), 120000)
let finished = false
function finish(code, message) {
  if (finished) return
  finished = true
  clearTimeout(timer)
  writeFileSync(join(data, 'evidence.json'), JSON.stringify({ code, message, checks, data, packaged: process.env.E2E_PACKAGED === '1' }, null, 2), 'utf8')
  console.log(JSON.stringify({ code, message, checks, data }))
  require('./finish-desktop.cjs').finishDesktop(app, BrowserWindow, code)
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
app.on('browser-window-created', (_, win) => {
  win.webContents.setBackgroundThrottling(false)
  win.webContents.on('did-finish-load', async () => {
    if (started) return
    started = true
    const js = code => win.webContents.executeJavaScript(code)
    const wait = async code => {
      for (let i = 0; i < 60; i++) { if (await js(code)) return; await delay(200) }
      throw Error('UI 未到达预期状态：' + code)
    }
    // React 受控组件：用原生 setter 写值并派发 input/change
    const fill = (selector, value) => js(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) throw Error('找不到控件 ' + ${JSON.stringify(selector)})
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
      return true
    })()`)
    const clickText = text => js(`(() => {
      const b = Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === ${JSON.stringify(text)})
      if (!b) throw Error('找不到按钮 ' + ${JSON.stringify(text)})
      if (b.disabled) throw Error('按钮被禁用 ' + ${JSON.stringify(text)})
      b.click()
      return true
    })()`)
    try {
      await wait('Boolean(window.novelStudio?.serverToken)')
      let config
      for (let i = 0; i < 60; i++) {
        config = await js('(async()=>({base:await window.novelStudio.getServerUrl(),token:window.novelStudio.serverToken}))()')
        if (config.base) break
        await delay(200)
      }
      const api = async (path, method = 'GET', body) => {
        const r = await fetch(config.base + path, { method, headers: { 'Content-Type': 'application/json', 'X-App-Token': config.token }, body: body ? JSON.stringify(body) : undefined })
        if (!r.ok) throw Error(path + ' HTTP ' + r.status)
        return r.json()
      }
      await api('/settings/providers', 'POST', { name: '界面测试供应商', baseUrl: 'http://127.0.0.1:1', apiKey: 'ui-test-not-a-real-key' })
      win.setMinimumSize(900, 600)
      win.setSize(1400, 900)
      await js(`location.hash = '/hotspots'; location.reload()`)
      await wait("document.querySelector('h1')?.textContent?.includes('热点库')")
      await wait("Boolean(document.querySelector('select[aria-label=\"采集源\"]'))")
      const capture = async name => {
        await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        await delay(200)
        const shot = await captureWithRetry(() => win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }))
        writeFileSync(join(data, name + '.png'), shot.image.toPNG())
      }
      await capture('hotspots-empty')
      checks.push('热点库路由与空态渲染')

      // D161：资产组默认折叠；点「更多」展开后长尾入口可达
      await js("(() => { const b = document.querySelector('.nav-more'); if (b) b.click(); return true })()")
      await delay(200)
      // 侧栏导航真实入口存在（侧栏条目是 <button>，不是 <a>）
      const navOk = await js("['热点库','词料库'].every(t => Array.from(document.querySelectorAll('button')).some(a => a.textContent.includes(t)))")
      if (!navOk) throw Error('侧栏缺少 热点库/词料库 入口')
      checks.push('侧栏导航含 热点库 / 词料库')

      // 采集表单：hot 源无须关键词可点；切到 baike（query 源）后按钮禁用
      await fill('select[aria-label="采集源"]', 'baidu')
      await wait("!Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '联网采集').disabled")
      await fill('select[aria-label="采集源"]', 'baike')
      await wait("Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '联网采集').disabled")
      await fill('select[aria-label="采集源"]', 'baidu')
      checks.push('采集源切换：query 源未填关键词按钮禁用')

      // 粘贴导入（真实 textarea 输入 + 点击导入）
      await fill('textarea[aria-label="热点文本"]', '雨夜守灯人 | 微博 | 2026-12-21 | 悬疑,夜 | 界面验收用')
      await clickText('导入文本')
      await wait("document.body.textContent.includes('雨夜守灯人')")
      const hotList = await api('/materials/hotspots/all')
      if (!hotList.cards.some(c => c.title === '雨夜守灯人')) throw Error('热点导入未落库')
      await capture('hotspots-imported')
      checks.push('热点粘贴导入 → 列表出现且服务端落库')

      // 删除
      await js("document.querySelector('button[aria-label=\"删除 雨夜守灯人\"]').click()")
      await wait("!document.body.textContent.includes('雨夜守灯人')")
      const hotAfter = await api('/materials/hotspots/all')
      if (hotAfter.cards.some(c => c.title === '雨夜守灯人')) throw Error('热点删除未生效')
      checks.push('热点删除 → 列表与服务端同步移除')

      // 侧栏真实点击进入词料库
      await js("Array.from(document.querySelectorAll('button')).find(a => a.textContent.trim() === '词料库').click()")
      await wait("document.querySelector('h1')?.textContent?.includes('词料库')")
      checks.push('侧栏点击进入词料库')
      await fill('textarea[aria-label="词料文本"]', '山雨欲来 | 短语 | 雨,氛围 | 古诗\n锈迹斑斑的铜钥匙 | 名物 | 钥匙,道具')
      await clickText('导入文本')
      await wait("document.body.textContent.includes('山雨欲来') && document.body.textContent.includes('锈迹斑斑的铜钥匙')")
      const lexList = await api('/materials/lexicon/all')
      if (lexList.entries.length !== 2) throw Error('词料导入条数不符：' + lexList.entries.length)
      const kinds = Object.fromEntries(lexList.entries.map(e => [e.text, e.kind]))
      if (kinds['山雨欲来'] !== 'phrase' || kinds['锈迹斑斑的铜钥匙'] !== 'name') throw Error('词料类型别名解析不符：' + JSON.stringify(kinds))
      await capture('lexicon-imported')
      checks.push('词料粘贴导入（短语/名物别名）→ 列表出现且服务端落库')

      // 文本筛选（受控 input）
      await fill('input[aria-label="词料筛选"]', '钥匙')
      await wait("document.body.textContent.includes('共 2 条，显示 1 条')")
      checks.push('词料文本筛选即时过滤并显示命中数')

      // 类型筛选切回全部后删除
      await fill('input[aria-label="词料筛选"]', '')
      await wait("!document.body.textContent.includes('显示 1 条')")
      await js("document.querySelector('button[aria-label=\"删除 山雨欲来\"]').click()")
      await wait("!document.body.textContent.includes('山雨欲来')")
      const lexAfter = await api('/materials/lexicon/all')
      if (lexAfter.entries.length !== 1) throw Error('词料删除后条数不符：' + lexAfter.entries.length)
      checks.push('词料删除 → 列表与服务端同步移除')

      finish(0, '素材页（热点库/词料库）界面验收通过')
    } catch (error) { finish(1, error.message) }
  })
})
mkdirSync(data, { recursive: true })
require(process.env.E2E_PACKAGED === '1' ? join(root, 'release/win-unpacked/resources/app.asar/out/main/index.js') : join(root, 'out/main/index.js'))
