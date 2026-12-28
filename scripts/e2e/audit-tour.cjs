// 作者视角全站审计巡检：打包态 Electron + 独立 userData + 零模型调用。
// 载入演示书 → 逐页截图/DOM 文本/按钮清单 → 工作台各步骤 → 章节执行页各页签 → 提示词/智能体/规则读取。
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { captureWithRetry } = require('./capture.cjs')
const root = join(__dirname, '../..')
const data = mkdtempSync(join(root, 'release/audit-tour-'))
app.setPath('userData', data)
app.setPath('sessionData', data)
delete process.env.ELECTRON_RENDERER_URL
delete process.env.PORTABLE_EXECUTABLE_DIR
delete process.env.AI_NOVEL_ALLOW_PLAINTEXT
BrowserWindow.prototype.show = function () {}
let started = false
const pages = []
const consoleErrors = []
const timer = setTimeout(() => finish(1, 'timeout'), 300000)
let finished = false
function finish(code, message) {
  if (finished) return
  finished = true
  clearTimeout(timer)
  writeFileSync(join(data, 'evidence.json'), JSON.stringify({ code, message, pages, consoleErrors: [...new Set(consoleErrors)].slice(0, 30), data, packaged: process.env.E2E_PACKAGED === '1' }, null, 2), 'utf8')
  console.log(JSON.stringify({ code, message, pages: pages.map(p => p.name), data }))
  require('./finish-desktop.cjs').finishDesktop(app, BrowserWindow, code)
}
const delay = ms => new Promise(r => setTimeout(r, ms))

app.on('browser-window-created', (_, win) => {
  win.webContents.setBackgroundThrottling(false)
  win.webContents.on('console-message', (...args) => {
    const d = args[0] && args[0].details ? args[0].details : null
    if (d) {
      if (d.level === 'error' || Number(d.level) >= 3) consoleErrors.push(String(d.message ?? '').slice(0, 300))
    } else if (Number(args[1]) >= 2) consoleErrors.push(String(args[2] ?? '').slice(0, 300))
  })
  win.webContents.on('did-finish-load', async () => {
    if (started) return
    started = true
    const js = code => win.webContents.executeJavaScript(code)
    const wait = async (code, timeout = 20000) => {
      const t0 = Date.now()
      while (Date.now() - t0 < timeout) {
        try { if (await js(code)) return true } catch { /* 页面重载时等待下一次轮询。 */ }
        await delay(150)
      }
      throw Error('timeout: ' + code)
    }
    const capture = async name => {
      await js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))')
      await delay(250)
      const shot = await captureWithRetry(() => win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }))
      const safe = String(name).replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
      writeFileSync(join(data, safe + '.png'), shot.image.toPNG())
    }
    const snap = async (name, extra = {}) => {
      const info = await js(`(() => {
        const vis = el => el.offsetParent !== null || getComputedStyle(el).position === 'fixed'
        const t = s => (s || '').replace(/\\s+/g, ' ').trim()
        const buttons = Array.from(document.querySelectorAll('button,[role=button],a')).filter(vis).map(b => t(b.textContent || b.getAttribute('aria-label') || '')).filter(Boolean)
        const inputs = Array.from(document.querySelectorAll('input,textarea,select')).filter(vis).map(i => ({ tag: i.tagName.toLowerCase(), ph: i.getAttribute('placeholder') || i.getAttribute('aria-label') || '', val: String(i.value || '').slice(0, 80) }))
        const h = Array.from(document.querySelectorAll('h1,h2,h3')).filter(vis).map(x => t(x.textContent)).slice(0, 30)
        return { hash: location.hash, h, buttons: [...new Set(buttons)].slice(0, 90), inputs: inputs.slice(0, 40), text: document.body.innerText.replace(/\\n{2,}/g, '\\n').slice(0, 6000) }
      })()`)
      pages.push({ name, ...info, ...extra })
      await capture(name)
      return info
    }
    try {
      await wait('Boolean(window.novelStudio && window.novelStudio.serverToken)')
      let config
      for (let i = 0; i < 60; i++) {
        config = await js('(async()=>({base:await window.novelStudio.getServerUrl(),token:window.novelStudio.serverToken}))()')
        if (config.base) break
        await delay(200)
      }
      if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/api$/.test(config?.base) || !config.token) throw Error('本地服务未就绪')
      const api = async (path, method = 'GET', body) => {
        const r = await fetch(config.base + path, { method, redirect: 'error', signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json', 'X-App-Token': config.token }, body: body ? JSON.stringify(body) : undefined })
        const text = await r.text()
        let json = null
        try { json = JSON.parse(text) } catch { /* 非 JSON 响应由调用方检查状态码与原始文本。 */ }
        return { status: r.status, json, text }
      }
      await api('/settings/onboarding/skip', 'POST')
      const demo = await api('/novels/import-demo', 'POST')
      const novelId = demo.json?.novelId || (await api('/novels')).json?.find?.(n => String(n.title).includes('演示书'))?.id || 1
      if (!Number.isSafeInteger(novelId) || novelId < 1) throw Error('无效的演示书编号')
      const meta = { novelId, demoStatus: demo.status }
      const detail = await api(`/novels/${novelId}`)
      const novel = detail.json?.novel || detail.json || {}
      meta.detailKeys = Object.keys(novel)
      meta.framingKeys = Object.keys(novel.framing || {})
      meta.framing = novel.framing || null
      meta.counts = { chaptersCount: novel.chaptersCount, chaptersDone: novel.chaptersDone, charactersCount: novel.charactersCount, volumesCount: novel.volumesCount, worldDone: novel.worldDone, stylesCount: novel.stylesCount, constraints: Array.isArray(novel.constraints) ? novel.constraints.length : novel.constraints }
      const world = await api(`/novels/${novelId}/world`)
      meta.world = world.json?.world ? { manualKeys: Object.keys(world.json.world.manual || {}), factions: (world.json.world.factions || []).length } : world.text.slice(0, 200)
      const chars = await api(`/novels/${novelId}/characters`)
      meta.characters = (chars.json?.characters || []).map(c => ({ name: c.name, status: c.status }))
      const chapters = await api(`/novels/${novelId}/chapters`)
      const chapterList = chapters.json?.chapters || []
      meta.chapters = chapterList.map(c => ({ id: c.id, title: c.title, status: c.status, wordCount: c.wordCount }))
      const chId = chapterList[0]?.id
      const ch = chId ? await api(`/novels/${novelId}/chapters/${chId}`) : null
      if (ch) meta.chapter1 = { keys: Object.keys(ch.json?.chapter || {}), contentLen: (ch.json?.chapter?.content || '').length, graphemes: new Set((ch.json?.chapter?.content || '').replace(/[\s\p{P}]/gu, '')).size }
      const q = await api(`/novels/${novelId}/consistency/quality${chId ? `?chapter=${chId}` : ''}`)
      meta.qualityKeys = q.json ? Object.keys(q.json) : null
      const qj = q.json || {}
      const firstQuality = Array.isArray(qj.quality) ? qj.quality[0] : qj.quality || (Array.isArray(qj.chapters) ? qj.chapters[0] : null)
      meta.qualitySample = firstQuality ? { chars: firstQuality.chars ?? firstQuality.quality?.chars, issues: (firstQuality.issues || firstQuality.quality?.issues || []).slice(0, 8) } : JSON.stringify(q.json).slice(0, 400)
      const iss = chId ? await api(`/novels/${novelId}/consistency/issues?chapter=${chId}`) : null
      meta.issuesChapter1 = iss?.json ? { count: (iss.json.issues || []).length, codes: (iss.json.issues || []).map(i => `${i.level}:${i.code}:${String(i.message).slice(0, 40)}`).slice(0, 20), earlyBook: iss.json.earlyBook } : null
      const desl = chId ? await api(`/novels/${novelId}/consistency/deslop`) : null
      meta.deslopKeys = desl?.json ? Object.keys(desl.json) : null
      const prompts = await api('/prompts')
      meta.prompts = (prompts.json?.prompts || []).map(p => ({ name: p.name, taskType: p.taskType, len: (p.template || '').length, head: (p.template || '').slice(0, 40) }))
      const agents = await api('/agents')
      meta.agents = (agents.json?.agents || []).map(a => ({ name: a.name, role: a.role, custom: a.custom, promptLen: (a.systemPrompt || '').length, bodyLen: (a.bodyMd || '').length, skillCount: (a.skills || []).length }))
      const styles = await api(`/novels/${novelId}/style`)
      meta.styles = styles.json ? Object.keys(styles.json) : null
      meta.stylesSample = JSON.stringify(styles.json).slice(0, 400)
      const baseChars = await api('/base-characters')
      meta.baseCharacters = Array.isArray(baseChars.json) ? baseChars.json.length : (baseChars.json?.items || baseChars.json?.characters || []).length
      const worldsTpl = await api('/world-templates')
      meta.worldTemplates = Array.isArray(worldsTpl.json) ? worldsTpl.json.length : (worldsTpl.json?.templates || []).length
      const anti = await api(`/novels/0/style/anti-ai/lexicon`)
      meta.antiAi = JSON.stringify(anti.json).slice(0, 500)
      console.log('META ' + JSON.stringify(meta))
      writeFileSync(join(data, 'api-meta.json'), JSON.stringify(meta, null, 2), 'utf8')

      await js(`history.replaceState(history.state, '', '#/novels/${novelId}'); location.reload()`)
      await wait("Boolean(document.querySelector('.workspace-step'))", 30000)
      win.setMinimumSize(1000, 650)
      win.setSize(1440, 900)

      // 工作台：展开所有分组，逐个步骤点开并取文本/截图
      // 只把本地计算出的数字序号传给页面，文字匹配留在测试进程。
      const clickWorkspace = async (kind, label) => {
        const selectors = {
          group: '.workspace-group-head',
          step: '.workspace-step',
          tab: '.workspace-resource button'
        }
        const selector = selectors[kind]
        const nodes = "Array.from(document.querySelectorAll('" + selector + "'))"
        const items = await js(nodes + ".map(b => ({ label: (b.querySelector('.workspace-step-label') || b).textContent.trim(), expanded: b.getAttribute('aria-expanded') === 'true' }))")
        const index = items.findIndex(item => kind === 'group' ? item.label.startsWith(label) : item.label === label)
        if (index < 0) return false
        if (kind === 'group' && items[index].expanded) return true
        return js("(() => { const b = " + nodes + "[" + index + "]; if (!b) return false; b.click(); return true })()")
      }
      const stepNames = ['项目设定', '创作约束', '世界观', '角色', '卷 / 章节规划', '写法引擎', '体检', '创作辅助', '关系图', '拆书', 'AI 团队']
      for (const g of ['写前', '规划', '质量']) {
        await clickWorkspace('group', g)
        await delay(120)
      }
      for (const label of stepNames) {
        const ok = await clickWorkspace('step', label)
        if (!ok) { pages.push({ name: 'workspace-' + label, missing: true }); continue }
        await delay(900)
        await snap('workspace-' + label)
      }

      // 章节执行页
      await js(`location.hash = '/novels/${novelId}/chapters'`)
      await wait("document.body.innerText.includes('演示书') || Boolean(document.querySelector('.resource-actions'))", 15000)
      await delay(600)
      await snap('chapter-empty')
      // 点第一章
      await js(`(() => { const b = Array.from(document.querySelectorAll('button,[role=button]')).find(x => x.textContent.includes('第一章')); if (b) b.click(); return Boolean(b) })()`)
      await delay(900)
      await snap('chapter-writing')
      // 左侧资源页签
      for (const tab of ['角色', '设定', '规则']) {
        const ok = await clickWorkspace('tab', tab)
        await delay(500)
        await snap('chapter-resource-' + tab, { tabClicked: ok })
      }
      // 右栏页签：检查
      const tabChecks = await js(`(() => { const all = Array.from(document.querySelectorAll('button')).filter(b => ['检查', '版本', '写作'].includes(b.textContent.trim())); return all.map(b => b.textContent.trim()) })()`)
      const clickedCheck = await js(`(() => { const b = Array.from(document.querySelectorAll('button')).find(x => x.textContent.trim() === '检查'); if (b) { b.click(); return true } return false })()`)
      await delay(600)
      await snap('chapter-check-tab', { tabChecks, clickedCheck })
      // 扫描按钮
      const scanBtns = await js(`Array.from(document.querySelectorAll('button')).map(b => b.textContent.replace(/\\s+/g,' ').trim()).filter(t => /扫描|体检|检查/.test(t))`)
      const clickedScan = await js(`(() => { const b = Array.from(document.querySelectorAll('button')).find(x => /扫描/.test(x.textContent)); if (b && !b.disabled) { b.click(); return b.textContent.trim() } return null })()`)
      await delay(2500)
      await snap('chapter-check-scanned', { scanBtns, clickedScan })
      // 去 AI 味 / 质量评分按钮
      const qualityBtn = await js(`(() => { const b = Array.from(document.querySelectorAll('button')).find(x => /质量评分|AI ?味评分|评分/.test(x.textContent)); if (b && !b.disabled) { b.click(); return b.textContent.trim() } return null })()`)
      await delay(2000)
      await snap('chapter-quality', { qualityBtn })

      // 全站页面巡检
      const routes = [
        ['shelf', '/'], ['help', '/help'], ['tasks', '/tasks'], ['follow-ups', '/follow-ups'],
        ['stats', `/novels/${novelId}/stats`], ['hub', `/novels/${novelId}/hub`], ['director', `/novels/${novelId}/director`],
        ['settings', '/settings'], ['prompt-workbench', '/prompt-workbench'], ['agents-library', '/agents-library'],
        ['studio', '/studio'], ['style-engine', '/style-engine'], ['story-modes', '/story-modes'], ['worlds', '/worlds'],
        ['knowledge', '/knowledge'], ['book-analysis', '/book-analysis'], ['genres', '/genres'], ['forge', '/forge'],
        ['hotspots', '/hotspots'], ['lexicon', '/lexicon'], ['anti-ai', '/anti-ai'], ['base-characters', '/base-characters'],
        ['titles', '/titles']
      ]
      for (const [name, route] of routes) {
        try {
          if (route === '/') {
            // 离开章节页时必须走真实路由，防止裸 hash 变更绕过离页守卫。
            await js(`[...document.querySelectorAll('button.nav-item')].find(b => b.textContent.trim() === '小说列表').click()`)
            await wait("location.hash === '#/' && !document.querySelector('.chapter-workspace')")
          } else {
            await js(`location.hash = ${JSON.stringify('#' + route)}`)
          }
          await delay(1100)
          await snap('page-' + name)
        } catch (e) { pages.push({ name: 'page-' + name, error: String(e.message || e) }) }
      }
      const failedPage = pages.find(page => page.error)
      if (failedPage) throw Error(failedPage.name + ' · ' + failedPage.error)
      if (consoleErrors.length) throw Error('巡检检测到控制台错误，详见 evidence.json')
      finish(0, 'audit tour done')
    } catch (error) { finish(1, String(error && error.message || error)) }
  })
})
mkdirSync(data, { recursive: true })
require(process.env.E2E_PACKAGED === '1' ? join(root, 'release/win-unpacked/resources/app.asar/out/main/index.js') : join(root, 'out/main/index.js'))
