// 作者视角完整走查（真实 Electron + 打包 asar + 独立 userData + 零模型调用）。
// 从首启引导 → 书架 → 建书 → 工作台 → 写第一章 → 检查 → 导出 → 统计，逐步截图并记录耗时/控件清单/控制台错误。
// 产出 release/walkthrough-*/evidence.json 与 *.png，供体验审计（某步失败继续收集，不是通过/失败门禁）。
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { captureWithRetry } = require('./capture.cjs')
const authorFlow = require('./author-flow.cjs')
// E2E_D185=1 只验收作者主线，任一步或控制台报错都会以非零状态退出。
const strictAuthor = process.env.E2E_D185 === '1'
if (strictAuthor && process.env.E2E_PACKAGED !== '1') throw Error('D185 必须使用打包态 E2E_PACKAGED=1')
const root = join(__dirname, '../..')
const data = mkdtempSync(join(root, 'release/walkthrough-'))
app.setPath('userData', data)
app.setPath('sessionData', data)
delete process.env.ELECTRON_RENDERER_URL
delete process.env.PORTABLE_EXECUTABLE_DIR
delete process.env.AI_NOVEL_ALLOW_PLAINTEXT
BrowserWindow.prototype.show = function () {}
let started = false
const steps = []
const consoleErrors = []
const consoleErrorDetails = []
const timer = setTimeout(() => finish(1, 'timeout'), 240000)
let finished = false
function finish(code, message) {
  if (finished) return
  finished = true
  clearTimeout(timer)
  writeFileSync(join(data, 'evidence.json'), JSON.stringify({ code, message, steps, consoleErrors: [...new Set(consoleErrors)].slice(0, 40), consoleErrorDetails: consoleErrorDetails.slice(0, 40), data, packaged: process.env.E2E_PACKAGED === '1' }, null, 2), 'utf8')
  console.log(JSON.stringify({ code, message, steps: steps.map(s => ({ name: s.name, ok: s.ok, ms: s.ms, error: s.error })), data }))
  require('./finish-desktop.cjs').finishDesktop(app, BrowserWindow, code)
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

app.on('browser-window-created', (_, win) => {
  win.webContents.setBackgroundThrottling(false)
  win.webContents.on('console-message', (...args) => {
    const a0 = args[0]
    const a1 = args[1]
    const d = a0 && a0.details ? a0.details : (a1 && typeof a1 === 'object' && typeof a1.message === 'string' ? a1 : null)
    if (d) {
      if (d.level === 'error' || Number(d.level) >= 3) {
        const msg = String(d.message ?? '')
        consoleErrors.push(msg.slice(0, 300))
        consoleErrorDetails.push({
          message: msg.slice(0, 1000),
          level: String(d.level ?? ''),
          source: String(d.source ?? ''),
          sourceUrl: String(d.sourceUrl ?? ''),
          lineNumber: Number(d.lineNumber) || 0,
          stack: typeof d.stack === 'string' ? d.stack.slice(0, 1000) : ''
        })
      }
    } else if (Number(a1) >= 2) {
      const msg = String(args[2] ?? '')
      consoleErrors.push(msg.slice(0, 300))
      consoleErrorDetails.push({
        message: msg.slice(0, 1000),
        level: String(a1 ?? ''),
        source: String(args[5] ?? ''),
        sourceUrl: String(args[4] ?? ''),
        lineNumber: Number(args[3]) || 0,
        stack: ''
      })
    }
  })
  win.webContents.on('did-finish-load', async () => {
    if (started) return
    started = true
    const js = code => win.webContents.executeJavaScript(code)
    const wait = async (code, timeout = 20000) => {
      const t0 = Date.now()
      while (Date.now() - t0 < timeout) {
        try { if (await js(code)) return } catch { /* 页面重载中 */ }
        await delay(150)
      }
      throw Error('UI 未到达预期状态：' + code)
    }
    const fill = (selector, value) => js(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) throw Error('找不到控件 ' + ${JSON.stringify(selector)})
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
      return true
    })()`)
    const clickText = text => js(`(() => {
      const vis = el => el.offsetParent !== null || getComputedStyle(el).position === 'fixed'
      const b = Array.from(document.querySelectorAll('button')).filter(vis).find(b => b.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(text)})
      if (!b) throw Error('找不到按钮 ' + ${JSON.stringify(text)})
      if (b.disabled) throw Error('按钮被禁用 ' + ${JSON.stringify(text)})
      b.click()
      return true
    })()`)
    const inv = () => js(`(() => {
      const vis = el => el.offsetParent !== null || getComputedStyle(el).position === 'fixed'
      const t = s => (s || '').replace(/\\s+/g, ' ').trim()
      const buttons = Array.from(document.querySelectorAll('button, [role=button], a')).filter(vis).map(b => t(b.textContent || b.getAttribute('aria-label') || '')).filter(Boolean)
      const h = Array.from(document.querySelectorAll('h1,h2,h3')).filter(vis).map(x => t(x.textContent)).slice(0, 10)
      return { hash: location.hash, h, buttons: [...new Set(buttons)].slice(0, 70), navItems: document.querySelectorAll('.nav-item').length }
    })()`)
    const bodyText = (n = 700) => js(`document.body.innerText.replace(/\\s+/g, ' ').slice(0, ${n})`)
    const shot = async name => {
      await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      await delay(220)
      const image = await captureWithRetry(() => win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }))
      writeFileSync(join(data, name + '.png'), image.image.toPNG())
    }
    const step = async (name, fn) => {
      if (strictAuthor && steps.some(s => !s.ok)) return
      const t0 = Date.now()
      try {
        const extra = await fn()
        steps.push({ name, ok: true, ms: Date.now() - t0, ...(extra || {}) })
      } catch (error) {
        steps.push({ name, ok: false, ms: Date.now() - t0, error: error.message })
        if (strictAuthor) await shot('d185-failure').catch(() => {})
      }
    }
    await wait('Boolean(window.novelStudio?.serverToken)')
    let config
    for (let i = 0; i < 80; i++) {
      config = await js('(async()=>({base:await window.novelStudio.getServerUrl(),token:window.novelStudio.serverToken}))()')
      if (config.base) break
      await delay(200)
    }
    const api = async (path, method = 'GET', body) => {
      const r = await fetch(config.base + path, { method, headers: { 'Content-Type': 'application/json', 'X-App-Token': config.token }, body: body ? JSON.stringify(body) : undefined })
      if (!r.ok) throw Error(path + ' HTTP ' + r.status)
      return r.json()
    }
    win.setMinimumSize(900, 600)
    win.setSize(1500, 960)
    let novelId = 0

    await step('首启引导·步骤1', async () => {
      await wait("document.body.textContent.includes('欢迎使用 AI 小说创作工作台')")
      await shot('01-onboarding-step1')
      return { inv: await inv(), screenText: await bodyText(600) }
    })

    await step('首启引导·步骤2（无 Key 视角）', async () => {
      await js("Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('下一步'))?.click()")
      await wait("document.body.textContent.includes('导入并测试连接') || document.body.textContent.includes('步骤 2 / 3')")
      await shot('02-onboarding-step2')
      return { inv: await inv(), screenText: await bodyText(500) }
    })

    await step('引导跳过：先跳过进入书架（离线试看）', async () => {
      const clicked = await js("(() => { const b = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('先跳过')); if (!b) return false; b.click(); return true })()")
      if (!clicked) throw Error('找不到「先跳过，稍后在设置里配」按钮')
      const t0 = Date.now()
      await wait("document.body.textContent.includes('我的书架')")
      const skipToShelfMs = Date.now() - t0
      const keyHint = await js("document.body.textContent.includes('未配置 API Key')")
      await js('location.reload()')
      await wait("document.body.textContent.includes('我的书架')")
      const skipPersisted = !(await js("document.body.textContent.includes('欢迎使用 AI 小说创作工作台')"))
      return { skipToShelfMs, keyHint, skipPersisted }
    })

    await step('注入测试供应商并重载', async () => {
      await api('/settings/providers', 'POST', { name: '走查测试供应商', baseUrl: 'http://127.0.0.1:1', apiKey: 'walkthrough-not-real-key' })
      const t0 = Date.now()
      await js('location.reload()')
      await wait("document.body.textContent.includes('我的书架')")
      await delay(500)
      return { reloadToShelfMs: Date.now() - t0 }
    })

    await step('书架·空态', async () => {
      await shot('03-shelf-empty')
      return { inv: await inv(), screenText: await bodyText(700) }
    })

    await step('新建小说（UI 表单）', async () => {
      await clickText('新建小说')
      await wait('Boolean(document.querySelector(\'input[placeholder^="例："]\'))')
      await fill('input[placeholder^="例："]', '雨夜的旧书店里，林晚发现一本会自己续写结局的账本。')
      await shot('04-shelf-create-form')
      const t0 = Date.now()
      await clickText('创建')
      await wait("location.hash.includes('/novels/')", 30000)
      await wait("Boolean(document.querySelector('.workspace-book-title'))", 30000)
      await delay(600)
      novelId = Number((await js('location.hash')).replace('#/novels/', '').split('/')[0])
      return { createToWorkspaceMs: Date.now() - t0, novelId }
    })

    await step('书工作台·首屏', async () => {
      await shot('05-workspace-landing')
      const stepsNav = await js("Array.from(document.querySelectorAll('.workspace-step-label')).map(x => (x.textContent || '').replace(/\\s+/g, ' ').trim())")
      const body = await bodyText(1500)
      if (body.includes('本书已完成')) throw Error('0 章书不应显示「本书已完成」')
      if (/AI 团队[^]{0,20}已完成/.test(body)) throw Error('AI 团队不应显示已完成')
      return { inv: await inv(), stepsNav: stepsNav || [], groups: await js("Array.from(document.querySelectorAll('.workspace-group-head')).map(x => (x.textContent || '').replace(/\\s+/g, ' ').trim())"), screenText: body.slice(0, 900) }
    })

    if (!strictAuthor) await step('书工作台·点开「卷 / 章节规划」', async () => {
      await js(`(() => {
        const has = Array.from(document.querySelectorAll('button')).some(b => (b.textContent || '').includes('卷 / 章节规划'))
        if (!has) {
          const g = Array.from(document.querySelectorAll('.workspace-group-head')).find(g => (g.textContent || '').includes('规划'))
          if (g) g.click()
        }
        return true
      })()`)
      await delay(200)
      const clicked = await js(`(() => {
        const b = Array.from(document.querySelectorAll('button')).find(b => (b.textContent || '').includes('卷 / 章节规划'))
        if (!b) return false
        b.click(); return true
      })()`)
      if (!clicked) throw Error('找不到步骤按钮 卷 / 章节规划')
      await delay(900)
      await shot('06-workspace-volumes')
      return { inv: await inv(), screenText: await bodyText(700) }
    })

    await step('工作台「写下一章」→章节执行页·空态', async () => {
      await js(`location.hash = '/novels/${novelId}'`)
      await wait("Boolean(document.querySelector('.workspace-book-title'))")
      await delay(400)
      const t0 = Date.now()
      await clickText('写下一章')
      await wait("Boolean(document.querySelector('.chapter-workspace'))")
      await delay(700)
      const loadMs = Date.now() - t0
      await shot('07-chapters-empty')
      return { loadMs, inv: await inv(), screenText: await bodyText(700) }
    })

    await authorFlow({ win, js, wait, clickText, fill, inv, bodyText, shot, step, api, novelId, delay })
    if (strictAuthor) {
      const failed = steps.find(s => !s.ok)
      if (failed || consoleErrors.length) return finish(1, failed?.error || '控制台报错')
      return finish(0, 'D185 作者主线验收完成')
    }

    await step('导出预览', async () => {
      await js("document.querySelector('.chapter-export summary')?.click()")
      await wait("Boolean(document.querySelector('.chapter-export-menu button'))")
      const t0 = Date.now()
      await js("Array.from(document.querySelectorAll('.chapter-export-menu button')).find(b => b.textContent.trim() === 'TXT').click()")
      await wait("Boolean(document.querySelector('[role=dialog][aria-label=\"导出预览\"]'))")
      await wait("Boolean(document.querySelector('[role=dialog][aria-label=\"导出预览\"] button'))")
      await delay(500)
      const previewReadyMs = Date.now() - t0
      await shot('14-export-preview')
      const dialog = await js("document.querySelector('[role=dialog][aria-label=\"导出预览\"]')?.innerText.replace(/\\s+/g,' ').slice(0, 800)")
      await js("Array.from(document.querySelectorAll('[role=dialog] button')).find(b => b.textContent.trim() === '取消')?.click()")
      await delay(200)
      return { previewReadyMs, dialogText: dialog }
    })

    await step('写作统计页', async () => {
      await js(`location.hash = '/novels/${novelId}/stats'`)
      await wait("Boolean(document.querySelector('h1'))")
      await delay(700)
      await shot('15-stats')
      return { inv: await inv(), screenText: await bodyText(600) }
    })

    await step('全局命令面板（Ctrl+K）', async () => {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'K', modifiers: ['control'] })
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'K', modifiers: ['control'] })
      await delay(500)
      await shot('16-command-palette')
      const open = await js("Boolean(document.querySelector('[role=dialog], [class*=command], [class*=palette]'))")
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
      await delay(200)
      return { paletteOpen: open, inv: await inv() }
    })

    await step('设置页', async () => {
      await js("location.hash = '/settings'")
      await wait("Boolean(document.querySelector('.settings-layout'))")
      await delay(700)
      await shot('17-settings')
      return { inv: await inv(), screenText: await bodyText(600) }
    })

    await step('侧栏折叠/展开与资产更多', async () => {
      await js("location.hash = '/'")
      await wait("document.body.textContent.includes('我的书架')")
      await delay(400)
      const before = await js("document.querySelectorAll('.nav-item').length")
      await js("document.querySelector('button[title=\"折叠侧栏\"]')?.click()")
      await delay(400)
      await shot('19-sidebar-collapsed')
      await js("document.querySelector('button[title=\"展开侧栏\"]')?.click()")
      await delay(400)
      const moreClicked = await js("(() => { const b = document.querySelector('.nav-more'); if (!b) return false; b.click(); return true })()")
      await delay(400)
      const after = await js("document.querySelectorAll('.nav-item').length")
      await shot('20-sidebar-assets-expanded')
      // D170：侧栏收拢为 5 组导航（旧入口全保留，无「更多」折叠）；入口数应 ≥25
      if (after < 25) throw Error(`侧栏入口应 ≥25，实际 ${after}`)
      return { before, after, moreClicked }
    })

    await step('切换主题（书架）', async () => {
      await js("location.hash = '/'")
      await wait("document.body.textContent.includes('我的书架')")
      await delay(500)
      const themes = await js("Array.from(document.querySelectorAll('.theme-dot')).map(b => ({ label: b.getAttribute('aria-label'), active: b.classList.contains('active') }))")
      const target = await js("(() => { const b = Array.from(document.querySelectorAll('.theme-dot')).find(b => !b.classList.contains('active')); if (b) { b.click(); return true } return false })()")
      await delay(500)
      await shot('18-shelf-theme-switched')
      return { themes, switched: target }
    })

    finish(0, '走查完成')
  })
})
mkdirSync(data, { recursive: true })
require(process.env.E2E_PACKAGED === '1' ? join(root, 'release/win-unpacked/resources/app.asar/out/main/index.js') : join(root, 'out/main/index.js'))
