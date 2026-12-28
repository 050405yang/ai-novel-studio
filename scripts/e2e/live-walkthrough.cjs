// 真实模型全流程走查（live-walkthrough）：打包态 Electron + 独立 userData + 真实网关（请保护本地测试目录和走查记录）。
// 覆盖：首启跳过 → 设置页新增供应商 + 连接测试 → 建书 → AI 方向/书名/项目设定/宏观规划 → 卷规划 → 空章节页 CTA → 节奏板 → 章节清单
//       → 生成正文(SSE) → 体检扫描 → 展开 → 让 AI 修这句 → 采用 → 从光标续写 → 采用 → 去 AI 味扫描/评分 → 导出预览 + TXT/EPUB 导出 → 统计 → 工作台进度。
// 仅显式配置且确认服务地址后运行，隔离走查不会调用这个入口。
const API_KEY = process.env.LIVE_API_KEY
const BASE_URL = process.env.LIVE_BASE_URL?.trim()
const MODEL = process.env.LIVE_MODEL || 'deepseek-v4.1-flash'
if (!API_KEY || !BASE_URL || !URL.canParse(BASE_URL)) {
  console.error('真实模型走查需要明确配置 LIVE_API_KEY 和 LIVE_BASE_URL，会消耗额度')
  process.exit(2)
}
const endpoint = new URL(BASE_URL)
if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
  console.error('请使用已核实的 HTTPS 模型服务地址，去掉凭据、查询参数和片段')
  process.exit(2)
}
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { captureWithRetry } = require('./capture.cjs')
const root = join(__dirname, '../..')
const RESUME = process.env.LIVE_RESUME === '1'
const data = RESUME && process.env.LIVE_DATA_DIR ? process.env.LIVE_DATA_DIR : mkdtempSync(join(root, 'release/live-data-'))
const out = mkdtempSync(join(root, 'release/live-walkthrough-'))
app.setPath('userData', data)
app.setPath('sessionData', data)
delete process.env.ELECTRON_RENDERER_URL
delete process.env.PORTABLE_EXECUTABLE_DIR
BrowserWindow.prototype.show = function () {}
let started = false
const steps = []
const consoleErrors = []
const consoleErrorDetails = []
const startedAt = Date.now()
const timer = setTimeout(() => finish(1, 'timeout'), 1500000)
let finished = false
function finish(code, message) {
  if (finished) return
  finished = true
  clearTimeout(timer)
  writeFileSync(
    join(out, 'evidence.json'),
    JSON.stringify({ code, message, totalMs: Date.now() - startedAt, model: MODEL, baseUrl: BASE_URL, steps, consoleErrors: [...new Set(consoleErrors)].slice(0, 40), consoleErrorDetails: consoleErrorDetails.slice(0, 40), data, packaged: process.env.E2E_PACKAGED === '1' }, null, 2),
    'utf8'
  )
  console.log(JSON.stringify({ code, message, out, steps: steps.map(s => ({ name: s.name, ok: s.ok, ms: s.ms, error: s.error })), consoleErrors: [...new Set(consoleErrors)].slice(0, 10) }))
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
    const wait = async (code, timeout = 20000, label = '') => {
      const t0 = Date.now()
      while (Date.now() - t0 < timeout) {
        try { if (await js(code)) return } catch { /* reloading */ }
        await delay(200)
      }
      throw Error('UI 未到达预期状态' + (label ? `（${label}）` : '') + '：' + code)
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
    const clickIncludes = text => js(`(() => {
      const vis = el => el.offsetParent !== null || getComputedStyle(el).position === 'fixed'
      const b = Array.from(document.querySelectorAll('button')).filter(vis).find(b => b.textContent.replace(/\\s+/g, ' ').includes(${JSON.stringify(text)}))
      if (!b) throw Error('找不到按钮(包含) ' + ${JSON.stringify(text)})
      if (b.disabled) throw Error('按钮被禁用(包含) ' + ${JSON.stringify(text)})
      b.click()
      return true
    })()`)
    const bodyText = (n = 700) => js(`document.body.innerText.replace(/\\s+/g, ' ').slice(0, ${n})`)
    const shot = async name => {
      await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      await delay(220)
      const image = await captureWithRetry(() => win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }))
      writeFileSync(join(out, name + '.png'), image.image.toPNG())
    }
    const RESUME_SKIP = new Set([
      '首启引导：跳过进入书架', '设置页：新增供应商（UI 表单）', '设置页：测试连接（真实网关）',
      '模型路由：prose/extraction/chat 指向新供应商与模型', '书架：新建小说（书名留空→灵感临时书名）',
      'AI 生成方向方案', '选择方向 → 生成候选书名 → 选书名', 'AI 生成项目设定（framing）', 'AI 生成宏观规划（macro）',
      '卷/章节规划：AI 生成卷规划（每卷 5 章）', '章节页空态：主 CTA「按卷纲生成章节清单」',
      '卷规划：生成节奏板（卷1）', '卷规划：生成章节清单（卷1）'
    ])
    if (process.env.LIVE_SKIP_TO === 'continue') {
      RESUME_SKIP.add('生成正文（真实模型 SSE 流式）')
      RESUME_SKIP.add('检查页签：扫描一致性问题')
      RESUME_SKIP.add('让 AI 修这句（展开 → 生成草稿 → 采用）')
    }
    const step = async (name, fn) => {
      if (RESUME && RESUME_SKIP.has(name)) {
        steps.push({ name, ok: true, ms: 0, skipped: true })
        return
      }
      const t0 = Date.now()
      console.log('[step] start ' + name)
      try {
        const extra = await fn()
        steps.push({ name, ok: true, ms: Date.now() - t0, ...(extra || {}) })
        console.log('[step] ok ' + name + ' ' + (Date.now() - t0) + 'ms')
      } catch (error) {
        let txt = ''
        try { txt = await bodyText(600) } catch { /* ignore */ }
        steps.push({ name, ok: false, ms: Date.now() - t0, error: String(error && error.message || error), screenText: txt })
        console.log('[step] FAIL ' + name + ': ' + String(error && error.message || error))
      }
    }
    const lastStepOk = () => steps.length === 0 || steps[steps.length - 1].ok
    const requireOk = name => { if (!lastStepOk()) throw Error('前一步失败，跳过：' + name) }

    await wait('Boolean(window.novelStudio?.serverToken)')
    let config
    for (let i = 0; i < 120; i++) {
      config = await js('(async()=>({base:await window.novelStudio.getServerUrl(),token:window.novelStudio.serverToken}))()')
      if (config.base) break
      await delay(200)
    }
    if (!config || !config.base) throw Error('拿不到内置服务地址')
    const api = async (path, method = 'GET', body) => {
      const r = await fetch(config.base + path, { method, headers: { 'Content-Type': 'application/json', 'X-App-Token': config.token }, body: body ? JSON.stringify(body) : undefined })
      if (!r.ok) {
        let detail = ''
        try { detail = (await r.text()).slice(0, 200) } catch { /* ignore */ }
        throw Error(path + ' HTTP ' + r.status + ' ' + detail)
      }
      return r.json()
    }
    const apiJson = async path => (await fetch(config.base + path, { headers: { 'X-App-Token': config.token } })).json()
    const apiText = async path => {
      const r = await fetch(config.base + path, { headers: { 'X-App-Token': config.token } })
      return { status: r.status, type: r.headers.get('content-type') || '', text: r.status === 200 ? await r.text() : '' }
    }
    const pollApi = async (path, check, timeout, label) => {
      const t0 = Date.now()
      while (Date.now() - t0 < timeout) {
        try { const j = await apiJson(path); if (check(j)) return j } catch { /* retry */ }
        await delay(800)
      }
      throw Error('API 轮询超时：' + label + ' (' + path + ')')
    }
    win.setMinimumSize(900, 600)
    win.setSize(1500, 960)
    const providerName = 'MengAPI 网关'
    let providerId = 0
    let novelId = RESUME ? Number(process.env.LIVE_NOVEL_ID || 1) : 0
    let chapterId = 0

    // 1) 首启引导：跳过（离线可试看）
    await step('首启引导：跳过进入书架', async () => {
      await wait("document.body.textContent.includes('欢迎使用 AI 小说创作工作台')", 30000)
      await shot('01-onboarding')
      await clickIncludes('先跳过')
      await wait("document.body.textContent.includes('我的书架')")
      await delay(500)
      return { screenText: await bodyText(300) }
    })

    // 2) 设置页：新增供应商 + 测试连接
    await step('设置页：新增供应商（UI 表单）', async () => {
      await js("location.hash = '/settings'")
      await wait("document.querySelector('h1')?.textContent?.includes('设置')")
      await wait("Boolean(document.querySelector('input[placeholder=\"名称\"]'))")
      await fill('input[placeholder="名称"]', providerName)
      await fill('input[placeholder^="base URL"]', BASE_URL)
      await fill('input[placeholder="sk-..."]', API_KEY)
      await delay(200)
      await clickText('保存供应商')
      await wait(`document.body.innerText.includes(${JSON.stringify(providerName)})`, 15000, 'provider card')
      await delay(500)
      const providers = (await apiJson('/settings/providers')).providers
      const mine = providers.find(p => p.name === providerName)
      if (!mine) throw Error('供应商未落库')
      if (!mine.hasKey) throw Error('供应商 hasKey=false')
      providerId = mine.id
      await shot('02-settings-provider')
      return { providerId, providers: providers.map(p => ({ name: p.name, hasKey: p.hasKey })) }
    })

    await step('设置页：测试连接（真实网关）', async () => {
      const t0 = Date.now()
      const clicked = await js(`(() => {
        const card = Array.from(document.querySelectorAll('.provider-card')).find(c => c.textContent.includes(${JSON.stringify(providerName)}))
        if (!card) return 'no-card'
        const b = Array.from(card.querySelectorAll('button')).find(b => b.textContent.includes('测试连接'))
        if (!b) return 'no-btn'
        if (b.disabled) return 'disabled'
        b.click(); return 'ok'
      })()`)
      if (clicked !== 'ok') throw Error('测试连接按钮不可用：' + clicked)
      const t1 = Date.now()
      while (Date.now() - t1 < 90000) {
        const body = await bodyText(4000)
        if (body.includes('连接成功')) return { testMs: Date.now() - t0 }
        if (body.includes('连接失败')) throw Error('连接失败：' + body.slice(0, 300))
        await delay(300)
      }
      throw Error('测试连接超时')
    })

    // 3) 模型路由：prose / extraction / chat → 新供应商 + 指定模型（配置类走 API，避免 9 行表单操作噪音）
    await step('模型路由：prose/extraction/chat 指向新供应商与模型', async () => {
      const routes = (await apiJson('/settings/model-routes')).routes
      const need = ['prose', 'extraction', 'chat']
      for (const r of routes) {
        if (!need.includes(r.taskType)) continue
        await api(`/settings/model-routes/${r.taskType}`, 'PUT', {
          providerId,
          model: MODEL,
          thinkingEnabled: r.thinkingEnabled,
          reasoningEffort: r.reasoningEffort,
          temperature: r.temperature,
          maxTokens: r.maxTokens,
          fallback: [{ providerId, model: MODEL }]
        })
      }
      const after = (await apiJson('/settings/model-routes')).routes.filter(r => need.includes(r.taskType))
      if (!after.every(r => r.providerId === providerId && r.model === MODEL)) throw Error('路由未生效')
      return { routes: after.map(r => `${r.taskType}→${r.model}`) }
    })

    // 4) 新建小说（不填书名，验证临时书名）
    await step('书架：新建小说（书名留空→灵感临时书名）', async () => {
      await js("location.hash = '/'")
      await wait("document.body.textContent.includes('我的书架')")
      await delay(400)
      await clickText('新建小说')
      await wait('Boolean(document.querySelector(\'input[placeholder^="例："]\'))')
      await fill('input[placeholder^="例："]', '雨夜的旧书店里，林晚发现一本会自己续写结局的账本，每写下一个名字，那个人就会在现实中消失。')
      await clickText('创建')
      await wait("location.hash.includes('/novels/')", 30000)
      await wait("Boolean(document.querySelector('.workspace-book-title'))", 30000)
      await delay(600)
      novelId = Number((await js('location.hash')).replace('#/novels/', '').split('/')[0])
      const title = await js("document.querySelector('.workspace-book-title')?.textContent?.trim()")
      const detail = (await apiJson(`/novels/${novelId}`)).novel || {}
      await shot('03-workspace-created')
      return { novelId, title, dbTitle: detail.title, inspiration: detail.inspiration }
    })

    // 5) 工作台：AI 方向 / 候选书名 / 项目设定 / 宏观规划
    await step('AI 生成方向方案', async () => {
      requireOk('directions')
      const t0 = Date.now()
      await clickText('AI 生成方向方案')
      await wait("document.body.innerText.includes('重做此方案') || Array.from(document.querySelectorAll('button')).some(b => b.textContent.includes('重新生成方向'))", 300000, 'directions')
      await wait("document.body.innerText.includes('重做此方案')", 300000, 'direction cards')
      await delay(400)
      await shot('04-directions')
      const cards = await js("Array.from(document.querySelectorAll('button')).filter(b => b.textContent.includes('重做此方案')).length")
      return { directionsMs: Date.now() - t0, cards }
    })

    await step('选择方向 → 生成候选书名 → 选书名', async () => {
      requireOk('titles')
      const t0 = Date.now()
      const clicked = await js(`(() => {
        const b = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('重做此方案'))
        if (!b) return false
        let el = b.parentElement
        while (el && !(el.textContent || '').includes('核心设定')) el = el.parentElement
        if (!el) return false
        el.click(); return true
      })()`)
      if (!clicked) throw Error('找不到方向卡')
      await wait('document.body.innerText.includes(\'候选书名（点击选用）\')', 240000, 'titles')
      await delay(300)
      await shot('05-titles')
      const picked = await js(`(() => {
        const label = Array.from(document.querySelectorAll('label')).find(l => l.textContent.includes('候选书名'))
        const btn = label && label.nextElementSibling && label.nextElementSibling.querySelector('button')
        if (!btn) return ''
        btn.click(); return btn.textContent.trim()
      })()`)
      if (!picked) throw Error('候选书名为空')
      // 书名输入失焦保存（focusout 冒泡到 React onBlur）
      await js(`(() => { const i = document.querySelector('input[placeholder="确认书名"]'); if (i) { i.focus(); i.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); i.blur() } })()`)
      let titleVia = 'blur'
      const t1 = Date.now()
      let dbTitle = ''
      while (Date.now() - t1 < 5000) {
        try { const d = (await apiJson(`/novels/${novelId}`)).novel || {}; dbTitle = d.title; if (d.title === picked) break } catch { /* retry */ }
        await delay(400)
      }
      if (dbTitle !== picked) {
        titleVia = 'api-fallback'
        await api(`/novels/${novelId}`, 'PATCH', { title: picked })
        await delay(500)
        dbTitle = ((await apiJson(`/novels/${novelId}`)).novel || {}).title
      }
      return { titlesMs: Date.now() - t0, picked, dbTitle, titleVia }
    })

    await step('AI 生成项目设定（framing）', async () => {
      requireOk('framing')
      const t0 = Date.now()
      await clickText('AI 生成项目设定')
      await wait("document.body.innerText.includes('故事梗概：')", 300000, 'framing')
      await delay(400)
      await shot('06-framing')
      const detail = (await apiJson(`/novels/${novelId}`)).novel || {}
      let framingKeys = []
      try { framingKeys = Object.keys(detail.framing || {}).filter(k => String((detail.framing || {})[k] || '').length > 0) } catch { /* ignore */ }
      return { framingMs: Date.now() - t0, framingKeys }
    })

    await step('AI 生成宏观规划（macro）', async () => {
      requireOk('macro')
      const t0 = Date.now()
      await clickText('AI 生成宏观规划')
      await wait("document.body.innerText.includes('故事引擎：')", 300000, 'macro')
      await delay(400)
      await shot('07-macro')
      return { macroMs: Date.now() - t0 }
    })

    // 6) 卷规划
    await step('卷/章节规划：AI 生成卷规划（每卷 5 章）', async () => {
      requireOk('volumes')
      const hasStep = await js("Array.from(document.querySelectorAll('.workspace-step')).some(b => (b.textContent || '').includes('卷 / 章节规划'))")
      if (!hasStep) {
        await js("(() => { const h = Array.from(document.querySelectorAll('.workspace-group-head')).find(h => (h.textContent || '').trim().startsWith('规划')); if (h) h.click(); return Boolean(h) })()")
      }
      await wait("Array.from(document.querySelectorAll('.workspace-step')).some(b => (b.textContent || '').includes('卷 / 章节规划'))", 5000, 'volumes-step')
      await js("Array.from(document.querySelectorAll('.workspace-step')).find(b => (b.textContent || '').includes('卷 / 章节规划')).click()")
      await wait("document.body.innerText.includes('整本卷规划')", 15000)
      await fill('input[title="每卷章数（可改）"]', '5')
      const t0 = Date.now()
      await clickText('AI 生成卷规划')
      await wait("Array.from(document.querySelectorAll('button')).some(b => b.textContent.trim() === '生成节奏板')", 300000, 'volumes')
      await delay(500)
      await shot('08-volumes')
      const vols = await apiJson(`/novels/${novelId}/volumes`)
      const list = vols.volumes || []
      if (!list.length) throw Error('卷规划为空')
      return { volumesMs: Date.now() - t0, volumes: list.map(v => ({ id: v.id, title: v.title, chaptersPerVolume: v.strategy && v.strategy.chaptersPerVolume })) }
    })

    // 7) 章节执行页空态 → 按卷纲生成章节清单 CTA（验证真实跳转行为）
    await step('章节页空态：主 CTA「按卷纲生成章节清单」', async () => {
      requireOk('empty-guide')
      await clickText('写下一章')
      await wait("Boolean(document.querySelector('.chapter-workspace'))", 15000)
      await wait("document.body.innerText.includes('还没开始写第一章')", 15000)
      await delay(400)
      await shot('09-empty-guide')
      const hasCta = await js("Array.from(document.querySelectorAll('button')).some(b => b.textContent.includes('按卷纲生成章节清单'))")
      if (!hasCta) throw Error('空态缺少「按卷纲生成章节清单」次按钮')
      await clickIncludes('按卷纲生成章节清单')
      await delay(800)
      const hash = await js('location.hash')
      const onVolumes = await js("document.body.innerText.includes('整本卷规划')")
      await shot('10-after-guide-cta')
      return { hasCta, hash, onVolumes, body: await bodyText(300) }
    })

    await step('卷规划：生成节奏板（卷1）', async () => {
      requireOk('beats')
      await wait("document.body.innerText.includes('整本卷规划')", 15000)
      const vols = (await apiJson(`/novels/${novelId}/volumes`)).volumes || []
      const vol = vols[0]
      if (!vol) throw Error('没有卷')
      const t0 = Date.now()
      const clicked = await js(`(() => {
        const b = Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '生成节奏板')
        if (!b) return 'no-btn'; if (b.disabled) return 'disabled'; b.click(); return 'ok'
      })()`)
      if (clicked !== 'ok') throw Error('生成节奏板不可点：' + clicked)
      await pollApi(`/novels/${novelId}/volumes/${vol.id}/beats`, j => (j.beats || []).length > 0, 300000, 'beats')
      await wait("Array.from(document.querySelectorAll('button')).some(b => b.textContent.trim() === '生成节奏板' && !b.disabled)", 15000)
      await delay(400)
      await shot('11-beats')
      const beats = (await apiJson(`/novels/${novelId}/volumes/${vol.id}/beats`)).beats || []
      return { beatsMs: Date.now() - t0, beats: beats.length }
    })

    await step('卷规划：生成章节清单（卷1）', async () => {
      requireOk('chapters-plan')
      const vols = (await apiJson(`/novels/${novelId}/volumes`)).volumes || []
      if (!vols[0]) throw Error('缺少卷，无法生成章节清单')
      const t0 = Date.now()
      const clicked = await js(`(() => {
        const b = Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '生成章节清单')
        if (!b) return 'no-btn'; if (b.disabled) return 'disabled'; b.click(); return 'ok'
      })()`)
      if (clicked !== 'ok') throw Error('生成章节清单不可点：' + clicked)
      const res = await pollApi(`/novels/${novelId}/chapters`, j => (j.chapters || []).length >= 5, 300000, 'chapters')
      await delay(500)
      await shot('12-chapters-generated')
      const list = res.chapters || []
      return { chaptersMs: Date.now() - t0, count: list.length, titles: list.slice(0, 6).map(c => c.title), statuses: [...new Set(list.map(c => c.status))] }
    })

    await step('章节执行页：选第一章', async () => {
      requireOk('select-chapter')
      await js(`location.hash = '/novels/${novelId}/chapters'`)
      await wait("Boolean(document.querySelector('.chapter-workspace'))", 15000)
      const chapters = (await apiJson(`/novels/${novelId}/chapters`)).chapters || []
      const first = chapters[0]
      if (!first) throw Error('没有章节')
      chapterId = first.id
      await wait("Array.from(document.querySelectorAll('.workspace-resource button')).length > 0", 10000)
      const clicked = await js(`(() => {
        const root = document.querySelector('.workspace-resource') || document
        const t = ${JSON.stringify(String(first.title).slice(0, 10))}
        const b = Array.from(root.querySelectorAll('button, [role=button]')).find(x => (x.textContent || '').includes(t))
        if (!b) return false
        b.click(); return true
      })()`)
      if (!clicked) throw Error('左栏找不到章节：' + first.title)
      await wait("Boolean(document.querySelector('.cm-content'))", 10000)
      await wait("document.body.innerText.includes('生成正文')", 15000)
      await delay(500)
      await shot('13-chapter-selected')
      return { chapterId, title: first.title, status: first.status }
    })

    await step('生成正文（真实模型 SSE 流式）', async () => {
      requireOk('generate')
      const clicked = await js(`(() => {
        const b = Array.from(document.querySelectorAll('.workspace-assistant button')).find(b => b.textContent.trim() === '生成正文')
        if (!b) return 'no-btn'; if (b.disabled) return 'disabled'; b.click(); return 'ok'
      })()`)
      if (clicked !== 'ok') throw Error('生成正文按钮不可点：' + clicked)
      await wait("document.body.innerText.includes('将生成正文')", 10000, 'confirm')
      const t0 = Date.now()
      // ConfirmDialog 无 role=dialog（仅固定遮罩内 .panel），按文案找面板里的「生成」按钮
      await js("(() => { const b = Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '生成' && !b.disabled); if (!b) throw Error('确认生成按钮不可用'); b.click(); return true })()")
      await wait("!document.body.innerText.includes('将生成正文')", 8000, 'confirm-closed')
      await wait("document.body.innerText.includes('取消生成') || Array.from(document.querySelectorAll('.workspace-assistant button')).some(b => b.textContent.includes('从光标续写'))", 60000, 'stream-start')
      await wait("document.body.innerText.includes('取消生成') || Array.from(document.querySelectorAll('.workspace-assistant button')).some(b => b.textContent.includes('从光标续写'))", 60000, 'stream-start')
      await wait("Array.from(document.querySelectorAll('.workspace-assistant button')).some(b => b.textContent.includes('从光标续写'))", 360000, 'generate-done')
      await wait("document.querySelector('.chapter-save-status')?.textContent?.includes('已保存')", 20000, 'saved')
      await delay(500)
      await shot('14-chapter-generated')
      const detail = await apiJson(`/novels/${novelId}/chapters/${chapterId}`)
      const content = (detail.chapter && detail.chapter.content) || ''
      if (content.length < 200) throw Error('生成正文过短：' + content.length)
      return { generateMs: Date.now() - t0, chars: content.length, status: detail.chapter.status, excerpt: content.slice(0, 60) }
    })

    let fixTarget = null
    await step('检查页签：扫描一致性问题', async () => {
      requireOk('scan')
      await js("Array.from(document.querySelectorAll('[role=tab]')).find(t => t.textContent.trim() === '检查').click()")
      await wait("document.body.innerText.includes('扫描一致性问题') || Array.from(document.querySelectorAll('button')).some(b => /^重新扫描/.test(b.textContent.trim()))", 10000)
      const hasBtn = await js("Array.from(document.querySelectorAll('button')).some(b => b.textContent.trim() === '扫描一致性问题')")
      const t0 = Date.now()
      if (hasBtn) await clickText('扫描一致性问题')
      await wait("Array.from(document.querySelectorAll('button')).some(b => /^重新扫描/.test(b.textContent.trim()) && !/扫描中/.test(b.textContent))", 90000, 'scan-done')
      await delay(400)
      await shot('15-check-issues')
      const issues = await apiJson(`/novels/${novelId}/consistency/issues?chapter=${chapterId}`)
      const detail = await apiJson(`/novels/${novelId}/chapters/${chapterId}`)
      const content = (detail.chapter && detail.chapter.content) || ''
      const list = issues.issues || []
      const active = list.filter(i => !i.deferred)
      const deferred = list.filter(i => i.deferred)
      fixTarget = active.find(i => i.quote && i.quote.length >= 4 && i.quote.length <= 120 && content.includes(i.quote)) || active.find(i => i.quote) || null
      return {
        scanMs: Date.now() - t0,
        total: list.length,
        active: active.map(i => ({ level: i.level, source: i.source, msg: String(i.message).slice(0, 40), hasQuote: Boolean(i.quote), quoteInContent: Boolean(i.quote && content.includes(i.quote)) })),
        deferred: deferred.length,
        earlyBook: issues.earlyBook,
        pickedFix: fixTarget ? { id: fixTarget.id, quote: fixTarget.quote && fixTarget.quote.slice(0, 40), msg: String(fixTarget.message).slice(0, 40) } : null
      }
    })

    await step('让 AI 修这句（展开 → 生成草稿 → 采用）', async () => {
      requireOk('ai-fix')
      if (!fixTarget) throw Error('没有可修的带原句问题')
      const contentBefore = ((await apiJson(`/novels/${novelId}/chapters/${chapterId}`)).chapter || {}).content || ''
      const opened = await js(`(() => {
        const cards = Array.from(document.querySelectorAll('.issue-card:not(.is-deferred)'))
        const target = cards.find(c => (c.textContent || '').includes(${JSON.stringify(String(fixTarget.quote || fixTarget.message.slice(0, 8)).slice(0, 24))}))
        if (!target) return 'no-card'
        if (!target.classList.contains('is-open')) {
          const t = target.querySelector('.issue-toggle'); if (!t) return 'no-toggle'; t.click()
        }
        return 'ok'
      })()`)
      if (opened !== 'ok') throw Error('展开问题卡失败：' + opened)
      await wait("document.body.innerText.includes('让 AI 修这句')", 5000)
      const clicked = await js(`(() => {
        const cards = Array.from(document.querySelectorAll('.issue-card:not(.is-deferred)'))
        const target = cards.find(c => (c.textContent || '').includes(${JSON.stringify(String(fixTarget.quote || fixTarget.message.slice(0, 8)).slice(0, 24))}))
        const b = target && Array.from(target.querySelectorAll('button')).find(b => b.textContent.trim() === '让 AI 修这句')
        if (!b) return 'no-btn'; if (b.disabled) return 'disabled'; b.click(); return 'ok'
      })()`)
      if (clicked !== 'ok') throw Error('让 AI 修这句不可点：' + clicked)
      const t0 = Date.now()
      await wait("document.body.innerText.includes('待采用结果 · 1')", 300000, 'ai-draft')
      await wait("Array.from(document.querySelectorAll('button')).some(b => b.textContent.trim() === '采用' && !b.disabled)", 15000, 'adopt-enabled')
      await delay(300)
      await shot('16-ai-fix-draft')
      const draftInfo = await js("(() => { const pre = Array.from(document.querySelectorAll('.workspace-preview pre')); const last = pre[pre.length - 1]; return last ? last.textContent.slice(0, 80) : '' })()")
      await clickText('采用')
      await wait("!document.body.innerText.includes('待采用结果 · 1')", 20000, 'adopted')
      await wait("document.querySelector('.chapter-save-status')?.textContent?.includes('已保存') || true", 10000)
      await delay(600)
      const detail = await apiJson(`/novels/${novelId}/chapters/${chapterId}`)
      const contentAfter = (detail.chapter && detail.chapter.content) || ''
      await shot('17-ai-fix-adopted')
      if (contentAfter === contentBefore) throw Error('采用后正文未变化')
      return { aiFixMs: Date.now() - t0, charsBefore: contentBefore.length, charsAfter: contentAfter.length, quoteStillPresent: fixTarget.quote ? contentAfter.includes(fixTarget.quote) : null, draftExcerpt: draftInfo }
    })

    await step('从光标续写 → 草稿 → 采用', async () => {
      requireOk('continue')
      await js("Array.from(document.querySelectorAll('[role=tab]')).find(t => t.textContent.trim() === '写作').click()")
      await wait("document.querySelector('.cm-content')", 8000)
      await js("document.querySelector('.cm-content').focus()")
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'End', modifiers: ['control'] })
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'End', modifiers: ['control'] })
      await delay(300)
      const contentBefore = ((await apiJson(`/novels/${novelId}/chapters/${chapterId}`)).chapter || {}).content || ''
      const t0 = Date.now()
      const clicked = await js(`(() => {
        const b = Array.from(document.querySelectorAll('.workspace-assistant button')).find(b => b.textContent.trim() === '从光标续写')
        if (!b) return 'no-btn'; if (b.disabled) return 'disabled'; b.click(); return 'ok'
      })()`)
      if (clicked !== 'ok') throw Error('从光标续写不可点：' + clicked)
      const waitT0 = Date.now()
      let draftSeen = false
      while (Date.now() - waitT0 < 180000) {
        const state = await js("({ draft: document.body.innerText.includes('待采用结果 · 1'), err: Array.from(document.querySelectorAll('.error-msg')).map(e => e.textContent).join(' | '), running: document.body.innerText.includes('正在处理') })")
        if (state.draft) { draftSeen = true; break }
        if (state.err) throw Error('续写报错：' + state.err)
        await delay(500)
      }
      if (!draftSeen) throw Error('续写 180s 未出草稿且无错误提示；面板文本：' + (await js("document.querySelector('.workspace-assistant')?.innerText?.slice(0, 300)")))
      await wait("Array.from(document.querySelectorAll('button')).some(b => b.textContent.trim() === '采用' && !b.disabled)", 15000, 'adopt-enabled')
      await delay(300)
      await shot('18-continue-draft')
      const draftLen = await js("(() => { const pre = Array.from(document.querySelectorAll('.workspace-preview pre')); const last = pre[pre.length - 1]; return last ? last.textContent.length : 0 })()")
      await clickText('采用')
      await wait("!document.body.innerText.includes('待采用结果 · 1')", 20000, 'adopted')
      await delay(800)
      const contentAfter = ((await apiJson(`/novels/${novelId}/chapters/${chapterId}`)).chapter || {}).content || ''
      await shot('19-continue-adopted')
      if (contentAfter.length <= contentBefore.length) throw Error('续写采用后正文未变长')
      return { continueMs: Date.now() - t0, charsBefore: contentBefore.length, charsAfter: contentAfter.length, draftLen }
    })

    await step('检查页签：去 AI 味扫描 + 章节 AI 味评分', async () => {
      requireOk('deslop')
      await js("Array.from(document.querySelectorAll('[role=tab]')).find(t => t.textContent.trim() === '检查').click()")
      await wait("document.body.innerText.includes('去 AI 味工作台')", 8000)
      const t0 = Date.now()
      const hasScan = await js("Array.from(document.querySelectorAll('button')).some(b => b.textContent.trim() === '扫描 AI 味')")
      if (hasScan) await clickText('扫描 AI 味')
      await wait("Array.from(document.querySelectorAll('button')).some(b => /^重新扫描（/.test(b.textContent.trim()))", 90000, 'deslop-scan')
      await delay(300)
      await shot('20-deslop')
      const deslopBtn = await js("Array.from(document.querySelectorAll('button')).find(b => /^重新扫描（/.test(b.textContent.trim()))?.textContent")
      const hasQ = await js("Array.from(document.querySelectorAll('button')).some(b => b.textContent.trim() === '运行 AI 味评分')")
      if (hasQ) await clickText('运行 AI 味评分')
      await wait("Array.from(document.querySelectorAll('button')).some(b => b.textContent.trim() === '重新评分')", 90000, 'quality')
      await delay(300)
      await shot('21-quality')
      const body = await bodyText(2500)
      const idx = body.indexOf('去 AI 味工作台')
      return { deslopMs: Date.now() - t0, deslopBtn, qualityBtn: '重新评分', snippet: idx >= 0 ? body.slice(idx, idx + 260) : body.slice(0, 260) }
    })

    await step('导出预览（TXT 弹窗）+ API 导出 TXT / EPUB', async () => {
      requireOk('export')
      await js("document.querySelector('.chapter-export summary')?.click()")
      await wait("Boolean(document.querySelector('.chapter-export-menu button'))", 5000)
      const t0 = Date.now()
      await js("Array.from(document.querySelectorAll('.chapter-export-menu button')).find(b => b.textContent.trim() === 'TXT').click()")
      await wait("Boolean(document.querySelector('[role=dialog][aria-label=\"导出预览\"]'))", 20000, 'preview-dialog')
      await wait("Boolean(document.querySelector('[role=dialog][aria-label=\"导出预览\"] button'))", 20000, 'preview-content')
      await delay(500)
      await shot('22-export-preview')
      const previewReadyMs = Date.now() - t0
      const dialogText = await js("document.querySelector('[role=dialog][aria-label=\"导出预览\"]')?.innerText.replace(/\\\\s+/g,' ').slice(0, 700)")
      await js("Array.from(document.querySelectorAll('[role=dialog] button')).find(b => b.textContent.trim() === '取消')?.click()")
      await delay(300)
      const tTxt = Date.now()
      const txt = await apiText(`/novels/${novelId}/export?format=txt`)
      const txtMs = Date.now() - tTxt
      const tEpub = Date.now()
      const epub = await apiText(`/novels/${novelId}/export?format=epub`)
      const epubMs = Date.now() - tEpub
      const detail = await apiJson(`/novels/${novelId}/chapters/${chapterId}`)
      const content = (detail.chapter && detail.chapter.content) || ''
      const snippet = content.slice(20, 50)
      if (txt.status !== 200 || txt.text.length < 300) throw Error('TXT 导出异常：status=' + txt.status + ' len=' + txt.text.length)
      if (snippet && !txt.text.includes(snippet)) throw Error('TXT 导出未包含本章正文片段')
      return { previewReadyMs, previewChars: dialogText ? dialogText.length : 0, txtStatus: txt.status, txtChars: txt.text.length, txtMs, epubStatus: epub.status, epubType: epub.type, epubChars: epub.text.length, epubMs }
    })

    await step('写作统计页', async () => {
      requireOk('stats')
      await js(`location.hash = '/novels/${novelId}/stats'`)
      await wait("Boolean(document.querySelector('h1'))", 15000)
      await delay(700)
      await shot('23-stats')
      return { screenText: await bodyText(400) }
    })

    await step('工作台收尾：进度/下一步横幅', async () => {
      requireOk('workspace-after')
      await js(`location.hash = '/novels/${novelId}'`)
      await wait("Boolean(document.querySelector('.workspace-book-title'))", 15000)
      await delay(800)
      await shot('24-workspace-after')
      const list = await apiJson('/novels')
      const n = (list.novels || []).find(x => x.id === novelId) || {}
      const detail = (await apiJson(`/novels/${novelId}`)).novel || {}
      return { progressLabel: n.progressLabel, progressPct: n.progressPct, statusLabel: n.statusLabel, isDone: n.isDone, targetChapters: n.targetChapters, chaptersTotal: n.chaptersTotal, chaptersDone: n.chaptersDone, title: detail.title, body: await bodyText(320) }
    })

    finish(steps.every(s => s.ok) ? 0 : 1, steps.every(s => s.ok) ? '真实模型全流程走查完成' : '存在失败步骤')
  })
})
mkdirSync(out, { recursive: true })
require(process.env.E2E_PACKAGED === '1' ? join(root, 'release/win-unpacked/resources/app.asar/out/main/index.js') : join(root, 'out/main/index.js'))
