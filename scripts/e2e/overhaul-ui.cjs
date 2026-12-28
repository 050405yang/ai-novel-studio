// 四战役整改 GUI 走查（打包态 Electron + 独立 userData + 零模型）：覆盖本轮新 UI 路径并截图 + evidence.json
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { captureWithRetry } = require('./capture.cjs')
const root = join(__dirname, '../..')
const data = mkdtempSync(join(root, 'release/overhaul-ui-'))
app.setPath('userData', data)
app.setPath('sessionData', data)
delete process.env.ELECTRON_RENDERER_URL
delete process.env.PORTABLE_EXECUTABLE_DIR
delete process.env.AI_NOVEL_ALLOW_PLAINTEXT
BrowserWindow.prototype.show = function () {}
let started = false
const steps = []
const consoleErrors = []
const timer = setTimeout(() => finish(1, 'timeout'), 180000)
process.on('unhandledRejection', (e) => finish(1, 'unhandled: ' + (e && e.message ? e.message : String(e))))
let finished = false
function finish(code, message) {
  if (finished) return
  finished = true
  clearTimeout(timer)
  const failed = steps.filter((s) => !s.ok)
  const finalCode = code || (failed.length > 0 ? 1 : 0)
  writeFileSync(join(data, 'evidence.json'), JSON.stringify({ code: finalCode, message, steps, failed: failed.map((f) => f.name), consoleErrors: [...new Set(consoleErrors)].slice(0, 40), data, packaged: process.env.E2E_PACKAGED === '1' }, null, 2), 'utf8')
  console.log(JSON.stringify({ code: finalCode, message, steps: steps.map((s) => ({ name: s.name, ok: s.ok, ms: s.ms, error: s.error })), data }))
  require('./finish-desktop.cjs').finishDesktop(app, BrowserWindow, finalCode)
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

app.on('browser-window-created', (_, win) => {
  win.webContents.setBackgroundThrottling(false)
  win.webContents.on('console-message', (...args) => {
    const a0 = args[0]; const a1 = args[1]
    const d = a0 && a0.details ? a0.details : (a1 && typeof a1 === 'object' && typeof a1.message === 'string' ? a1 : null)
    if (d) { if (d.level === 'error' || Number(d.level) >= 3) consoleErrors.push(String(d.message ?? '').slice(0, 300)) }
    else if (Number(a1) >= 2) consoleErrors.push(String(args[2] ?? '').slice(0, 300))
  })
  win.webContents.on('did-finish-load', async () => {
    if (started) return
    started = true
    const js = (code) => win.webContents.executeJavaScript(code)
    const wait = async (code, timeout = 20000) => {
      const t0 = Date.now()
      while (Date.now() - t0 < timeout) {
        try { if (await js(code)) return } catch { /* reloading */ }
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
    const clickText = (text) => js(`(() => {
      const vis = (el) => el.offsetParent !== null || getComputedStyle(el).position === 'fixed'
      const b = Array.from(document.querySelectorAll('button')).filter(vis).find((b) => b.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(text)})
      if (!b) throw Error('找不到按钮 ' + ${JSON.stringify(text)})
      if (b.disabled) throw Error('按钮被禁用 ' + ${JSON.stringify(text)})
      b.click(); return true
    })()`)
    const clickLast = (text) => js(`(() => {
      const vis = (el) => el.offsetParent !== null || getComputedStyle(el).position === 'fixed'
      const list = Array.from(document.querySelectorAll('button')).filter(vis).filter((b) => b.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(text)})
      const b = list[list.length - 1]
      if (!b) throw Error('找不到按钮 ' + ${JSON.stringify(text)})
      b.click(); return true
    })()`)
    const bodyText = (n = 1200) => js(`document.body.innerText.replace(/\\s+/g, ' ').slice(0, ${n})`)
    const shot = async (name) => {
      await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      await delay(220)
      const image = await captureWithRetry(() => win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }))
      writeFileSync(join(data, name + '.png'), image.image.toPNG())
    }
    const step = async (name, fn) => {
      const t0 = Date.now()
      try { const extra = await fn(); steps.push({ name, ok: true, ms: Date.now() - t0, ...(extra || {}) }) }
      catch (error) { steps.push({ name, ok: false, ms: Date.now() - t0, error: error.message }); try { await shot('FAIL-' + name.replace(/[^\w\u4e00-\u9fff]+/g, '_').slice(0, 24)) } catch { /* ignore */ } }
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
      const t = await r.text()
      let j = null
      try { j = JSON.parse(t) } catch { j = t }
      return { status: r.status, json: j }
    }
    win.setMinimumSize(900, 600)
    win.setSize(1500, 960)
    let novelId = 0
    let demoId = 0
    let demoVolId = 0

    await step('跳过引导到书架', async () => {
      await wait("document.body.textContent.includes('欢迎使用 AI 小说创作工作台') || document.body.textContent.includes('我的书架')")
      const onWelcome = await js("document.body.textContent.includes('欢迎使用 AI 小说创作工作台')")
      if (onWelcome) {
        await js("Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('下一步'))?.click()")
        await wait("document.body.textContent.includes('先跳过')")
        await js("Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('先跳过'))?.click()")
      }
      await wait("document.body.textContent.includes('我的书架')")
      return { skipped: onWelcome }
    })

    await step('七要素建书（灵感池→仅 2 项必填→工作台）', async () => {
      await js("location.hash = '#/inspirations'")
      await wait("Boolean(document.querySelector('input[placeholder^=\"灵感标题\"]'))", 15000)
      await fill('input[placeholder^="灵感标题"]', '雨夜守灯人')
      await fill('textarea[placeholder^="灵感正文"]', '灯灭则人散')
      await clickText('存入灵感池')
      await wait("Boolean(Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '七要素建书'))", 15000)
      await clickText('七要素建书')
      await wait("document.body.textContent.includes('七要素建书 ·')")
      await clickText('按七要素创建小说')
      await wait("location.hash.includes('/novels/')", 20000)
      await wait("Boolean(document.querySelector('.workspace-book-title'))")
      await delay(500)
      novelId = Number((await js('location.hash')).replace('#/novels/', '').split(/[/?]/)[0])
      const c = await api(`/novels/${novelId}/contracts`)
      const parts = c.json.parts || []
      const ok = parts.length === 6 && parts.find((p) => p.key === 'core_appeal')?.body.includes('雨夜守灯人')
      if (!ok) throw Error('七要素建书未生成六部契约')
      await shot('01-workspace-after-wizard')
      return { novelId, tentative: c.json.readiness?.tentative, blank: c.json.readiness?.blank }
    })

    await step('契约六部编辑/留白', async () => {
      await wait("document.body.textContent.includes('作品契约 · 书核六部')")
      const edited = await js(`(() => {
        const panels = Array.from(document.querySelectorAll('.panel'))
        const p = panels.find((x) => x.textContent.includes('题材与读者定位'))
        if (!p) return 'no-panel'
        const ta = p.querySelector('textarea')
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, '都市悬疑 · 手编契约')
        ta.dispatchEvent(new Event('input', { bubbles: true }))
        const btn = Array.from(p.querySelectorAll('button')).find((b) => b.textContent.trim() === '已确认')
        btn.click()
        return 'ok'
      })()`)
      if (edited !== 'ok') throw Error('契约面板未找到')
      await delay(150)
      await js(`(() => { const p = Array.from(document.querySelectorAll('.panel')).find((x) => x.textContent.includes('题材与读者定位')); const b = Array.from(p.querySelectorAll('button')).find((b) => b.textContent.trim() === '保存'); b.click(); return true })()`)
      await wait(`(async()=>{ const r = await fetch(${JSON.stringify(config.base + '/novels/' + novelId + '/contracts')}, {headers:{'X-App-Token':${JSON.stringify(config.token)}}}); const j = await r.json(); return j.parts?.find(p=>p.key==='genre_positioning')?.state==='confirmed' && j.parts?.find(p=>p.key==='genre_positioning')?.body.includes('手编契约') })()`)
      await js(`(() => { const p = Array.from(document.querySelectorAll('.panel')).find((x) => x.textContent.includes('创作禁区与不可妥协项')); const b = Array.from(p.querySelectorAll('button')).find((b) => b.textContent.trim() === '留白'); b.click(); return true })()`)
      await delay(150)
      await js(`(() => { const p = Array.from(document.querySelectorAll('.panel')).find((x) => x.textContent.includes('创作禁区与不可妥协项')); const b = Array.from(p.querySelectorAll('button')).find((b) => b.textContent.trim() === '保存'); b.click(); return true })()`)
      await wait(`(async()=>{ const r = await fetch(${JSON.stringify(config.base + '/novels/' + novelId + '/contracts')}, {headers:{'X-App-Token':${JSON.stringify(config.token)}}}); const j = await r.json(); return j.parts?.find(p=>p.key==='taboos')?.state==='blank' })()`)
      await shot('02-contract-parts')
      return { edited: true }
    })

    await step('世界书条目新增/编辑', async () => {
      await js(`history.replaceState(history.state, '', '#/novels/${novelId}?tab=world'); location.reload()`)
      await wait("document.body.textContent.includes('世界观 · 世界书')", 25000)
      await wait("Boolean(Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '新增条目'))", 15000)
      await clickText('新增条目')
      await wait("Boolean(document.querySelector('input[placeholder^=\"名称（必填）\"]'))", 10000)
      await fill('input[placeholder^="名称（必填）"]', '临江古玩街')
      await fill('textarea[placeholder^="描述/设定正文"]', '黄昏灯笼亮起的老街')
      await clickText('保存条目')
      await wait(`(async()=>{ const r = await fetch(${JSON.stringify(config.base + '/novels/' + novelId + '/worldbook/entries')}, {headers:{'X-App-Token':${JSON.stringify(config.token)}}}); const j = await r.json(); return j.entries?.some(e=>e.name==='临江古玩街') })()`)
      await wait("Array.from(document.querySelectorAll('.panel')).some((p) => p.textContent.includes('临江古玩街') && !p.querySelector('textarea'))", 10000)
      await js(`(() => {
        const card = Array.from(document.querySelectorAll('.panel')).find((p) => p.textContent.includes('临江古玩街') && p.querySelector('textarea') === null)
        if (!card) return false
        const btns = Array.from(card.querySelectorAll('button'))
        const pencil = btns[1]
        if (!pencil) return false
        pencil.click(); return true
      })()`)
      await wait("Boolean(document.querySelector('textarea[placeholder*=\"描述/设定正文\"]'))", 10000)
      await js(`(() => {
        const ta = Array.from(document.querySelectorAll('textarea')).find((t) => t.placeholder && t.placeholder.includes('描述/设定正文'))
        if (!ta) return false
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, '更新后的描述：灯笼老街')
        ta.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      })()`)
      await clickLast('保存条目')
      await wait(`(async()=>{ const r = await fetch(${JSON.stringify(config.base + '/novels/' + novelId + '/worldbook/entries')}, {headers:{'X-App-Token':${JSON.stringify(config.token)}}}); const j = await r.json(); return j.entries?.some(e=>e.name==='临江古玩街' && e.description.includes('更新后的描述')) })()`)
      await shot('03-worldbook')
      return { ok: true }
    })

    await step('角色完整建档', async () => {
      await js(`history.replaceState(history.state, '', '#/novels/${novelId}?tab=characters'); location.reload()`)
      await wait("document.body.textContent.includes('角色档案')", 25000)
      await js("Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('新建角色'))?.click()")
      await wait("Boolean(document.querySelector('input[placeholder=\"如：林默\"]'))", 10000)
      await fill('input[placeholder="如：林默"]', '林默')
      await fill('input[placeholder="主角 / 配角 / 反派"]', '主角')
      await fill('textarea[placeholder="性格与行为习惯"]', '冷静谨慎')
      await clickText('保存角色卡')
      await wait(`(async()=>{ const r = await fetch(${JSON.stringify(config.base + '/novels/' + novelId + '/characters')}, {headers:{'X-App-Token':${JSON.stringify(config.token)}}}); const j = await r.json(); return j.characters?.some(c=>c.name==='林默' && c.personality==='冷静谨慎') })()`)
      await shot('04-character-full')
      return { ok: true }
    })

    await step('演示书导入 + 卷纲/细纲编辑', async () => {
      const imp = await api('/novels/import-demo', 'POST', {})
      if (imp.status !== 201) throw Error('演示书导入失败 ' + imp.status)
      demoId = imp.json.novelId
      const vols = await api(`/novels/${demoId}/volumes`)
      demoVolId = vols.json.volumes[0].id
      await js(`history.replaceState(history.state, '', '#/novels/${demoId}?tab=volumes'); location.reload()`)
      await wait("document.body.textContent.includes('全书章节')", 25000)
      await clickText('展开')
      await wait("document.body.textContent.includes('卷纲四段')")
      await js(`(() => {
        const p = Array.from(document.querySelectorAll('.panel')).find((x) => x.textContent.includes('卷纲四段'))
        const ta = p.querySelector('textarea')
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, '入局—追查—兑现（走查修改）')
        ta.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      })()`)
      await clickText('保存卷纲')
      await wait(`(async()=>{ const r = await fetch(${JSON.stringify(config.base + '/novels/' + demoId + '/volumes/' + demoVolId + '/plan')}, {headers:{'X-App-Token':${JSON.stringify(config.token)}}}); const j = await r.json(); return j.plan?.sections?.narrativeStructure?.includes('走查修改') })()`)
      await clickText('细纲')
      await wait("document.body.textContent.includes('章细纲 ·')")
      await js(`(() => {
        const panels = Array.from(document.querySelectorAll('.panel')).filter((x) => Array.from(x.querySelectorAll('strong')).some((s) => s.textContent.startsWith('章细纲 ·')))
        const p = panels[panels.length - 1]
        if (!p) throw Error('章细纲面板未找到')
        const label = Array.from(p.querySelectorAll('label')).find((l) => l.textContent.includes('章节功能'))
        const input = label && label.querySelector('input')
        if (!input) throw Error('章节功能输入框未找到')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '走查填写的章节功能')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      })()`)
      await clickText('保存细纲')
      await delay(600)
      await shot('05-volume-outline')
      return { demoId, demoVolId }
    })

    await step('演示书正常正文与字数（3 章 ≥1800 汉字）', async () => {
      const chs = await api(`/novels/${demoId}/chapters`)
      const ids = (chs.json.chapters || []).map((c) => c.id)
      const counts = []
      for (const id of ids) {
        const d = await api(`/novels/${demoId}/chapters/${id}`)
        counts.push((d.json.chapter.content.match(/[\u4e00-\u9fff]/g) || []).length)
      }
      if (ids.length !== 3 || counts.some((n) => n < 1800)) throw Error('演示书正文字数不足：' + counts.join(','))
      await js(`history.replaceState(history.state, '', '#/novels/${demoId}/chapters'); location.reload()`)
      await wait("Boolean(document.querySelector('.cm-editor'))", 25000)
      await delay(500)
      await shot('06-demo-chapter-page')
      return { counts }
    })

    await step('字数体检告警（短章主检查立即报 LENGTH_LOW）', async () => {
      const ch = await api(`/novels/${novelId}/chapters`, 'POST', { title: '短章体检' })
      const chapterId = ch.json.id
      const save = await api(`/novels/${novelId}/chapters/${chapterId}`, 'PATCH', { expectedContent: '', operationId: 'overhaul-short-1', content: '他走进门，坐了下来。', status: 'written' })
      if (save.status !== 200) throw Error('短章保存失败 ' + save.status)
      const issues = await api(`/novels/${novelId}/consistency/issues`)
      const low = (issues.json.issues || []).find((i) => i.code === 'LENGTH_LOW')
      if (!low || !/低于下限 1800/.test(low.message)) throw Error('主检查未报字数下限')
      await js(`history.replaceState(history.state, '', '#/novels/${novelId}/chapters?chapter=${chapterId}'); location.reload()`)
      await wait("Boolean(document.querySelector('.cm-editor'))", 25000)
      await clickText('检查')
      await wait("Boolean(Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('扫描一致性问题')))", 15000)
      await js("Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('扫描一致性问题')).click()")
      await wait("document.body.textContent.includes('重新扫描（')", 15000)
      await delay(300)
      const hasWarn = await js("document.body.textContent.includes('低于下限 1800')")
      if (!hasWarn) throw Error('检查页未显示字数告警：' + await bodyText(500))
      await shot('07-length-warning')
      return { message: low.message }
    })

    await step('写前预检与字数进度（写作 tab）', async () => {
      const ch = await api(`/novels/${novelId}/chapters`, 'POST', { title: '预检章' })
      const chapterId = ch.json.id
      const save = await api(`/novels/${novelId}/chapters/${chapterId}`, 'PATCH', { expectedContent: '', operationId: 'overhaul-prewrite-1', content: '他推门而入，屋里没有灯。', status: 'written' })
      if (save.status !== 200) throw Error('预检章保存失败 ' + save.status)
      await js(`history.replaceState(history.state, '', '#/novels/${novelId}/chapters?chapter=${chapterId}'); location.reload()`)
      await wait("Boolean(document.querySelector('.cm-editor'))", 25000)
      await wait("Boolean(document.querySelector('[data-testid=\"prewrite-panel\"]'))", 20000)
      await wait("Boolean(document.querySelector('[data-testid=\"length-status\"]'))", 15000)
      const txt = await js("document.querySelector('[data-testid=\"length-status\"]').textContent")
      if (!/目标 \d+ 字/.test(String(txt))) throw Error('字数进度文本异常：' + txt)
      const pre = await api(`/novels/${novelId}/chapters/${chapterId}/prewrite`)
      if (pre.status !== 200 || !pre.json.nextAction?.key) throw Error('预检接口异常 ' + pre.status)
      await shot('14-prewrite-and-length')
      return { lengthStatus: String(txt).trim(), nextAction: pre.json.nextAction.key, blockers: pre.json.precheck.blockers }
    })

    await step('发布资料面板：选平台/生成/保存/检查/一键修复（检查 tab）', async () => {
      const chs = await api(`/novels/${novelId}/chapters`)
      const chapterId = (chs.json.chapters || []).find((c) => c.title === '预检章')?.id ?? (chs.json.chapters || [])[0]?.id
      if (!chapterId) throw Error('预检章不存在')
      await js(`history.replaceState(history.state, '', '#/novels/${novelId}/chapters?chapter=${chapterId}'); location.reload()`)
      await wait("Boolean(document.querySelector('.cm-editor'))", 25000)
      await clickText('检查')
      await wait("Boolean(document.querySelector('[data-testid=\"publish-panel\"]'))", 20000)
      await wait("(() => { const b = document.querySelector('[data-testid=\"publish-check-btn\"]'); return b && !b.disabled })()", 15000)
      await fill('[data-testid="publish-platform-select"]', 'fanqie')
      await wait(`(async()=>{ const r = await fetch(${JSON.stringify(config.base + '/novels/' + novelId + '/publish-kit')}, {headers:{'X-App-Token':${JSON.stringify(config.token)}}}); const j = await r.json(); return j.platform === 'fanqie' })()`, 15000)
      await wait("(() => { const b = document.querySelector('[data-testid=\"publish-generate\"]'); return b && !b.disabled })()", 15000)
      await js("document.querySelector('[data-testid=\"publish-generate\"]').click()")
      await wait(`(async()=>{ const r = await fetch(${JSON.stringify(config.base + '/novels/' + novelId + '/publish-kit')}, {headers:{'X-App-Token':${JSON.stringify(config.token)}}}); const j = await r.json(); return (j.fields?.find(f=>f.key==='blurb')?.value?.length || 0) >= 50 && j.fields?.find(f=>f.key==='book_title')?.status === 'suggested' })()`, 20000)
      await wait("(() => { const b = document.querySelector('[data-testid=\"publish-save\"]'); return b && !b.disabled })()", 15000)
      await fill('[data-testid="publish-field-blurb"]', '太短简介')
      await js("document.querySelector('[data-testid=\"publish-save\"]').click()")
      await wait(`(async()=>{ const r = await fetch(${JSON.stringify(config.base + '/novels/' + novelId + '/publish-kit')}, {headers:{'X-App-Token':${JSON.stringify(config.token)}}}); const j = await r.json(); return j.fields?.find(f=>f.key==='blurb')?.value === '太短简介' })()`, 15000)
      await wait("(() => { const b = document.querySelector('[data-testid=\"publish-check-btn\"]'); return b && !b.disabled })()", 15000)
      await js("document.querySelector('[data-testid=\"publish-check-btn\"]').click()")
      await wait("document.querySelector('[data-testid=\"publish-check-list\"]')?.textContent.includes('简介')", 20000)
      const listText = await js("document.querySelector('[data-testid=\"publish-check-list\"]').textContent")
      if (!/失败 [1-9]/.test(String(listText))) throw Error('检查列表未显示失败：' + listText)
      await wait("(() => { const b = document.querySelector('[data-testid=\"publish-fix-btn\"]'); return b && !b.disabled })()", 15000)
      await js("document.querySelector('[data-testid=\"publish-fix-btn\"]').click()")
      await wait("document.body.textContent.includes('平台格式修复：改动')", 25000)
      await delay(300)
      const after = await api(`/novels/${novelId}/publish-check`, 'POST', { platform: 'fanqie' })
      await shot('17-publish-panel')
      return { chapterId, fail: after.json.summary?.fail, warn: after.json.summary?.warn }
    })

    await step('导出预览：发布检查 fail 阻断 → 修正字段 → warn 确认', async () => {
      await js("document.querySelector('.chapter-export summary')?.click()")
      await wait("Boolean(document.querySelector('.chapter-export-menu button'))", 10000)
      await js("Array.from(document.querySelectorAll('.chapter-export-menu button')).find((b) => b.textContent.trim() === 'TXT').click()")
      await wait("Boolean(document.querySelector('[role=dialog][aria-label=\"导出预览\"]'))", 15000)
      await wait("Boolean(document.querySelector('[data-testid=\"export-check-blocked\"]'))", 15000)
      const blockedText = await js("document.querySelector('[data-testid=\"export-check-blocked\"]').textContent")
      const dlDisabled = await js("(() => { const b = Array.from(document.querySelectorAll('[role=dialog] button')).find(x => /下载 TXT/.test(x.textContent || '')); return Boolean(b && b.disabled) })()")
      if (!dlDisabled) throw Error('fail 时下载按钮未禁用')
      await shot('18-export-blocked')
      await js("Array.from(document.querySelectorAll('[role=dialog] button')).find((b) => b.textContent.trim() === '取消').click()")
      await delay(200)
      await wait("(() => { const b = document.querySelector('[data-testid=\"publish-save\"]'); return b && !b.disabled })()", 15000)
      await fill('[data-testid="publish-field-blurb"]', '雨夜小镇的守灯人每次点灯都要交出一段记忆；灯灭的夜里，他必须决定用哪一段记忆换回整条街的光，也要查明是谁在暗中收集这些记忆。')
      await js("document.querySelector('[data-testid=\"publish-save\"]').click()")
      await wait(`(async()=>{ const r = await fetch(${JSON.stringify(config.base + '/novels/' + novelId + '/publish-kit')}, {headers:{'X-App-Token':${JSON.stringify(config.token)}}}); const j = await r.json(); return j.fields?.find(f=>f.key==='blurb')?.status === 'suggested' })()`, 15000)
      const pc = await api(`/novels/${novelId}/publish-check`, 'POST', { platform: 'fanqie' })
      if (pc.json.summary?.fail !== 0) throw Error('修正简介后仍有失败：' + JSON.stringify((pc.json.results || []).filter((r) => r.level === 'fail')))
      await js("document.querySelector('.chapter-export summary')?.click()")
      await wait("Boolean(document.querySelector('.chapter-export-menu button'))", 10000)
      await js("Array.from(document.querySelectorAll('.chapter-export-menu button')).find((b) => b.textContent.trim() === 'TXT').click()")
      await wait("Boolean(document.querySelector('[data-testid=\"export-check-panel\"]'))", 15000)
      const hasBlocked = await js("Boolean(document.querySelector('[data-testid=\"export-check-blocked\"]'))")
      if (hasBlocked) throw Error('修正字段后导出预览仍被阻断')
      const warnCount = pc.json.summary?.warn ?? 0
      if (warnCount > 0) {
        await wait("Boolean(document.querySelector('[data-testid=\"export-warn-confirm\"]'))", 10000)
        const before = await js("Array.from(document.querySelectorAll('[role=dialog] button')).find(x => /下载 TXT/.test(x.textContent || '')).disabled")
        if (!before) throw Error('warn 未确认前下载按钮未禁用')
        await js("document.querySelector('[data-testid=\"export-warn-confirm\"]').click()")
        await wait("!Array.from(document.querySelectorAll('[role=dialog] button')).find(x => /下载 TXT/.test(x.textContent || '')).disabled", 10000)
      }
      await shot('19-export-warn-confirm')
      await js("Array.from(document.querySelectorAll('[role=dialog] button')).find((b) => b.textContent.trim() === '取消').click()")
      return { blockedText: String(blockedText).slice(0, 80), warn: warnCount }
    })

    await step('从已写章节提取候选（演示书 settle）', async () => {
      await js(`history.replaceState(history.state, '', '#/novels/${demoId}?tab=volumes'); location.reload()`)
      await wait("document.body.textContent.includes('沉淀提取')", 25000)
      await clickText('提取已写章节设定')
      await wait('Boolean(document.querySelector(\'[data-testid^="settle-chapter-"]:enabled\'))')
      await js('document.querySelector(\'[data-testid^="settle-chapter-"]\').click()')
      await wait('Boolean(document.querySelector(\'[data-testid="settle-run"]:enabled\'))')
      await js('document.querySelector(\'[data-testid="settle-run"]\').click()')
      await wait('Boolean(document.querySelector(\'[data-testid="settle-progress"][data-status="done"]\'))', 20000)
      await wait(`(async()=>{ const r = await fetch(${JSON.stringify(config.base + '/novels/' + demoId + '/settle/candidates?status=pending')}, {headers:{'X-App-Token':${JSON.stringify(config.token)}}}); const j = await r.json(); return Array.isArray(j.candidates) && j.candidates.length > 0 })()`, 20000)
      await wait("document.body.textContent.includes('待处理')")
      await shot('08-settle-candidates')
      const cands = await api(`/novels/${demoId}/settle/candidates?status=pending`)
      return { pending: cands.json.candidates.length }
    })

    await step('反 AI 词库非空', async () => {
      await js("history.replaceState(history.state, '', '#/anti-ai'); location.reload()")
      await wait("document.body.textContent.includes('反 AI 规则')", 20000)
      await wait("document.body.textContent.includes('仿佛')", 15000)
      await shot('09-anti-ai-lexicon')
      const pr = await api('/prompts')
      const anti = (pr.json.prompts || []).filter((p) => String(p.taskType).startsWith('anti_ai_'))
      if (anti.length < 2) throw Error('反 AI 词库未入库')
      return { antiRows: anti.length }
    })

    await step('智能体 ≥12 且技能挂载非 0', async () => {
      await js("history.replaceState(history.state, '', '#/agents-library'); location.reload()")
      await wait("document.body.textContent.includes('智能体库')", 20000)
      await wait("document.body.textContent.includes('技能（')", 15000)
      await delay(500)
      const agents = await api('/agents')
      const list = agents.json.agents || []
      if (list.length < 12 || list.some((a) => !(a.skillCount > 0))) throw Error('智能体或技能挂载不足')
      await shot('10-agents-library')
      return { agents: list.length, minSkills: Math.min(...list.map((a) => a.skillCount)) }
    })

    await step('提示词工作台条数与长度', async () => {
      await js("history.replaceState(history.state, '', '#/prompt-workbench'); location.reload()")
      await wait("document.body.textContent.includes('提示词工作台')", 20000)
      await wait("document.body.textContent.includes('全部提示词资产')", 15000)
      const pr = await api('/prompts')
      const list = pr.json.prompts || []
      const long = list.filter((p) => !String(p.taskType).startsWith('anti_ai_') && String(p.template).length >= 500)
      if (list.length < 45 || long.length < 45) throw Error('提示词条数/长度不足')
      await shot('11-prompt-workbench')
      return { total: list.length, long: long.length }
    })

    await step('拆书预检（TXT 粘贴 → 分章）', async () => {
      await js("history.replaceState(history.state, '', '#/reference'); location.reload()")
      await wait("Boolean(document.querySelector('textarea[placeholder^=\"粘贴参考书正文\"]'))", 20000)
      await fill('textarea[placeholder^="粘贴参考书正文"]', '第一章 起\n他推开旧书店的门，手里攥着旧纸条。\n\n第二章 承\n灯下放着一本没有署名的册子。')
      await clickText('预检')
      await wait("document.body.textContent.includes('2 章')", 15000)
      await shot('12-reference-precheck')
      return { ok: true }
    })

    await step('完本入口与取消完本', async () => {
      await js(`history.replaceState(history.state, '', '#/novels/${demoId}?tab=design'); location.reload()`)
      await wait("document.body.textContent.includes('作品契约 · 书核六部')", 25000)
      await wait("Boolean(Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '确认完本'))", 15000)
      await clickText('确认完本')
      await delay(250)
      await wait("document.body.textContent.includes('确认将本书标记为已完本')", 10000)
      await clickLast('确认完本')
      await wait(`(async()=>{ const r = await fetch(${JSON.stringify(config.base + '/novels/' + demoId + '/completion')}, {headers:{'X-App-Token':${JSON.stringify(config.token)}}}); const j = await r.json(); return j.done === true })()`)
      await shot('13-completed-state')
      await clickText('取消完本')
      await delay(250)
      await wait("document.body.textContent.includes('取消完本后本书恢复为写作中')", 10000)
      await clickLast('取消完本')
      await wait(`(async()=>{ const r = await fetch(${JSON.stringify(config.base + '/novels/' + demoId + '/completion')}, {headers:{'X-App-Token':${JSON.stringify(config.token)}}}); const j = await r.json(); return j.done === false })()`)
      return { ok: true }
    })

    await step('写作统计：质量趋势 + 覆盖账本', async () => {
      await js(`history.replaceState(history.state, '', '#/novels/${demoId}/stats'); location.reload()`)
      await wait("Boolean(document.querySelector('[data-testid=\"quality-trend-panel\"]'))", 25000)
      await wait("document.querySelector('[data-testid=\"quality-trend-panel\"]').textContent.includes('达标率')", 20000)
      await wait("Boolean(document.querySelector('[data-testid=\"override-ledger-panel\"]'))", 20000)
      const t = await api(`/novels/${demoId}/quality-trend`)
      if (t.status !== 200 || typeof t.json.summary?.onTargetRate !== 'number') throw Error('质量趋势接口异常 ' + t.status)
      await shot('15-stats-trend-ledger')
      return { onTargetRate: t.json.summary.onTargetRate, rows: (await api(`/novels/${demoId}/override-ledger`)).json.rows?.length ?? 0 }
    })

    await step('爆款能力：黄金三章体检 + 开篇规划 + 爽点循环 + 伏笔F-01 + 张力policy + 开书 brief', async () => {
      await js(`history.replaceState(history.state, '', '#/novels/${demoId}/stats'); location.reload()`)
      await wait("Boolean(document.querySelector('[data-testid=\"golden-three-panel\"]'))", 25000)
      await wait("Boolean(document.querySelector('[data-testid=\"golden-three-summary\"]'))", 20000)
      await wait("Boolean(document.querySelector('[data-testid=\"golden-three-threshold-verdict\"]'))", 20000)
      const g3Api = await api(`/novels/${demoId}/golden-three`)
      if (!g3Api.json?.thresholdVerdict || typeof g3Api.json.thresholdVerdict.counts?.p1 !== 'number') throw Error('golden-three 缺 thresholdVerdict')
      const panelText = await js("document.querySelector('[data-testid=\"golden-three-panel\"]').textContent")
      for (const kw of ['章末钩子率', '爽点循环索引 RH', '伏笔跨章 F-01', '卷级张力 policy']) {
        if (!panelText.includes(kw)) throw Error('黄金三章面板缺段：' + kw)
      }
      await js("(() => { const b = Array.from(document.querySelectorAll('[data-testid=\"opening-plan-preview\"] button')).find(x => x.textContent.includes('生成三章规划')); if (b) b.click(); return Boolean(b) })()")
      await wait("Boolean(document.querySelector('[data-testid=\"opening-plan-data\"]'))", 20000)
      const g3 = await api(`/novels/${demoId}/golden-three`)
      if (g3.status !== 200 || !Array.isArray(g3.json?.chapters)) throw Error('golden-three 接口异常 ' + g3.status)
      const rh = await api(`/novels/${demoId}/payoff-loop`)
      if (rh.status !== 200 || !Array.isArray(rh.json?.cycles)) throw Error('payoff-loop 接口异常 ' + rh.status)
      const tp = await api(`/novels/${demoId}/tension-policy`)
      if (tp.status !== 200 || !Array.isArray(tp.json?.policy?.volumes)) throw Error('tension-policy 接口异常 ' + tp.status)
      await shot('15b-golden-three')
      await js(`history.replaceState(history.state, '', '#/novels/${demoId}?tab=design'); location.reload()`)
      await wait("Boolean(document.querySelector('[data-testid=\"book-brief-panel\"]'))", 25000)
      await fill('[data-testid="brief-logline"]', '守灯人每次点灯都要交出一段记忆')
      await js("document.querySelector('[data-testid=\"brief-save\"]').click()")
      await wait("document.querySelector('[data-testid=\"book-brief-panel\"]').textContent.includes('作者已确认')", 20000)
      await wait("document.querySelector('[data-testid=\"first30-promises\"]') && document.querySelector('[data-testid=\"first30-promises\"]').textContent.includes('第 3 / 10 / 30 章')", 15000)
      await shot('15c-book-brief')
      return { chapters: g3.json.chapters.length, cycles: rh.json.summary?.cycleCount ?? 0, policyVolumes: tp.json.policy.volumes.length }
    })

    await step('创作工艺：影响分析面板', async () => {
      await js(`history.replaceState(history.state, '', '#/novels/${demoId}?tab=craft'); location.reload()`)
      await wait("Boolean(document.querySelector('[data-testid=\"impact-analysis-panel\"]'))", 25000)
      await fill('textarea[aria-label="影响分析变更描述"]', '把守灯人的灯改成必须用寿命点亮')
      await clickText('分析影响')
      await wait("document.querySelector('[data-testid=\"impact-analysis-panel\"]').textContent.includes('命中词：')", 25000)
      await shot('16-impact-analysis')
      return { ok: true }
    })

    await step('审读闭环：目标冻结/结论口径/确认重开/按段修稿预览应用', async () => {
      const ch = await api(`/novels/${demoId}/chapters`, 'POST', { title: '审读闭环章' })
      const cid = ch.json?.id ?? ch.json?.chapterId ?? ch.json?.chapter?.id
      if (!cid) throw Error('创建审读闭环章失败 ' + JSON.stringify(ch.json))
      const save = await api(`/novels/${demoId}/chapters/${cid}`, 'PATCH', { expectedContent: '', operationId: 'overhaul-review-1', content: '他仿佛站在门口，缓缓抬头。', status: 'written' })
      if (save.status !== 200) throw Error('保存审读闭环章失败 ' + save.status)
      const run = await api(`/novels/${demoId}/review/run`, 'POST', { chapterId: cid, strict: false })
      if (run.status !== 200 || !(run.json?.round?.findings?.length > 0)) throw Error('审读未产出发现项 ' + run.status)
      await js(`history.replaceState(history.state, '', '#/novels/${demoId}/stats'); location.reload()`)
      await wait("Boolean(document.querySelector('[data-testid=\"review-panel\"]'))", 25000)
      await wait(`Array.from(document.querySelectorAll('select[aria-label="审读章节"] option')).some(o => o.value === ${JSON.stringify(String(cid))})`, 20000)
      await fill('select[aria-label="审读章节"]', String(cid))
      await wait("Boolean(document.querySelector('[data-testid=\"review-verdict\"]'))", 20000)
      await wait("Boolean(document.querySelector('[data-testid=\"review-verdict-layers\"]'))", 20000)
      await wait("Boolean(document.querySelector('[data-testid=\"reader-perspective-panel\"]'))", 20000)
      await wait("Boolean(document.querySelector('[data-testid=\"reader-run-btn\"]'))", 10000)
      const verdictText = await js("document.querySelector('[data-testid=\"review-verdict\"]').textContent")
      if (!verdictText.includes('REJECT') && !verdictText.includes('CONCERNS')) throw Error('结论口径未展示 ' + verdictText)
      await js("document.querySelector('[data-testid=\"review-confirm-btn\"]').click()")
      await wait("document.body.textContent.includes('已确认采纳（apply）')", 15000)
      await wait("Boolean(document.querySelector('[data-testid=\"review-reopen-btn\"]'))", 10000)
      const hasLocate = await js("(() => { const b = document.querySelector('[data-testid=\"review-quote-locate\"]'); if (!b) return false; b.click(); return true })()")
      if (hasLocate) await wait("Boolean(document.querySelector('[data-testid=\"review-quote-highlight\"]'))", 10000)
      await js("document.querySelector('[data-testid=\"review-reopen-btn\"]').click()")
      await wait("document.body.textContent.includes('已重开（authorReopened）')", 15000)
      await fill('[data-testid="revision-contract-input"]', JSON.stringify({
        authorGuidance: '清理 AI 腔，保留动作',
        instructions: [{ target: 1, action: 'replace', text: '他站在门口，缓缓抬头。', linked: [], reason: '去掉仿佛', skipped: false, evidence: '' }]
      }))
      await js("document.querySelector('[data-testid=\"revision-preview-btn\"]').click()")
      await wait("Boolean(document.querySelector('[data-testid=\"revision-preview\"]')) && document.querySelector('[data-testid=\"revision-preview\"]').textContent.includes('校验通过')", 20000)
      await wait("(() => { const b = document.querySelector('[data-testid=\"revision-apply-btn\"]'); return b && !b.disabled })()", 10000)
      await js("document.querySelector('[data-testid=\"revision-apply-btn\"]').click()")
      await wait("document.body.textContent.includes('已应用修稿')", 15000)
      const chAfter = await api(`/novels/${demoId}/chapters/${cid}`)
      const afterContent = chAfter.json?.chapter?.content ?? chAfter.json?.content ?? ''
      if (!String(afterContent).includes('他站在门口，缓缓抬头。')) throw Error('修稿未写入正文')
      await js("document.querySelector('[data-testid=\"goal-check-btn\"]').click()")
      await wait("document.body.textContent.includes('目标冻结核对完成')", 20000)
      const snapText = await js("document.querySelector('[data-testid=\"goal-freeze-status\"]').textContent")
      if (!snapText.includes('第') || !snapText.includes('fresh')) throw Error('目标冻结状态未展示 ' + snapText)
      const confs = await api(`/novels/${demoId}/review/confirmations?chapterId=${cid}`)
      if (confs.status !== 200 || !(confs.json?.confirmations?.length >= 1)) throw Error('确认快照未落库')
      await shot('18-review-closed-loop')
      return { verdict: verdictText.trim().slice(0, 40), confirmations: confs.json.confirmations.length, snapshot: snapText.trim().slice(0, 60) }
    })

    await step('布局红线：平台 rubric 预览 + 读者视角 + 工作台预检同时可用', async () => {
      await js(`history.replaceState(history.state, '', '#/novels/${demoId}/stats'); location.reload()`)
      await wait("Boolean(document.querySelector('[data-testid=\"golden-three-panel\"]'))", 25000)
      await wait("Boolean(document.querySelector('[data-testid=\"platform-rubric-preview\"]'))", 20000)
      const rubricInPanel = await js("Boolean(document.querySelector('[data-testid=\"golden-three-panel\"] [data-testid=\"platform-rubric-preview\"]'))")
      if (!rubricInPanel) throw Error('platform-rubric-preview 未内嵌 golden-three-panel（占 main 槽）')
      await wait("Boolean(document.querySelector('[data-testid=\"review-panel\"]'))", 20000)
      await wait("Array.from(document.querySelectorAll('select[aria-label=\"审读章节\"] option')).some(o => o.value)", 20000)
      const pickVal = await js("(() => { const s = document.querySelector('select[aria-label=\"审读章节\"]'); const opts = Array.from(s.options).filter(o => o.value); const pick = opts.find(o => o.textContent.includes('审读闭环章')) || opts[opts.length - 1]; return pick ? pick.value : '' })()")
      if (!pickVal) throw Error('审读章节下拉没有可选项')
      await fill('select[aria-label="审读章节"]', pickVal)
      await delay(400)
      await js("(() => { const b = Array.from(document.querySelectorAll('button')).find(x => x.textContent.includes('看最近记录')); if (b && !b.disabled) b.click(); return Boolean(b) })()")
      await wait("Boolean(document.querySelector('[data-testid=\"reader-perspective-panel\"]'))", 20000)
      const readerInPanel = await js("Boolean(document.querySelector('[data-testid=\"review-panel\"] [data-testid=\"reader-perspective-panel\"]'))")
      if (!readerInPanel) throw Error('reader-perspective-panel 未内嵌 review-panel（占 main 槽）')
      await shot('19b-layout-redline-stats')
      const chs = await api(`/novels/${demoId}/chapters`)
      const cid = (chs.json.chapters || [])[0]?.id
      if (!cid) throw Error('没有可打开的章节')
      await js(`history.replaceState(history.state, '', '#/novels/${demoId}/chapters?chapter=${cid}'); location.reload()`)
      await wait("Boolean(document.querySelector('.cm-editor'))", 25000)
      await wait("Boolean(document.querySelector('[data-testid=\"prewrite-panel\"]'))", 20000)
      const coexist = await js("Boolean(document.querySelector('aside.workspace-assistant [data-testid=\"prewrite-panel\"]')) && Boolean(document.querySelector('.cm-editor'))")
      if (!coexist) throw Error('工作台预检与主编辑/对话区未同时存在')
      await shot('19c-layout-redline-workspace')
      return { rubric: true, reader: true, prewrite: true }
    })

    await step('战役八：next-action / 状态投影 / 写后轻检 / 别名候选 / 预算规划', async () => {
      const na = await api(`/novels/${demoId}/next-action`)
      if (na.status !== 200 || !na.json?.nextAction?.key) throw Error('next-action 接口异常 ' + na.status)
      await js(`history.replaceState(history.state, '', '#/novels/${demoId}?tab=design'); location.reload()`)
      await wait("Boolean(document.querySelector('[data-testid=\"next-action-bar\"]'))", 25000)
      await wait("Boolean(document.querySelector('[data-testid=\"next-action-go\"]'))", 15000)
      await js(`history.replaceState(history.state, '', '#/novels/${demoId}/stats'); location.reload()`)
      await wait("Boolean(document.querySelector('[data-testid=\"state-projection-panel\"]'))", 25000)
      await wait("Boolean(document.querySelector('[data-testid=\"light-check-panel\"]'))", 20000)
      await wait("Boolean(document.querySelector('[data-testid=\"alias-queue-panel\"]'))", 20000)
      const sp = await api(`/novels/${demoId}/state-projection`)
      if (sp.status !== 200 || typeof sp.json?.chapterNo !== 'number') throw Error('state-projection 接口异常 ' + sp.status)
      const lc = await api(`/novels/${demoId}/light-check`)
      if (lc.status !== 200 || lc.json?.ok !== true) throw Error('light-check 接口异常 ' + lc.status)
      const bp = await api(`/novels/${demoId}/context/budget-plan`, 'POST', { jobKind: 'chapter_draft', draftUnits: 1 })
      if (bp.status !== 200 || !bp.json?.decision) throw Error('budget-plan 接口异常 ' + bp.status)
      await shot('20-story-state')
      return { stage: na.json.stage, chapterNo: sp.json.chapterNo, lightIssues: lc.json.issues?.length ?? 0, budget: bp.json.decision }
    })

    finish(0, 'done')
  })
})
app.whenReady().then(() => {})
mkdirSync(data, { recursive: true })
require(process.env.E2E_PACKAGED === '1' ? join(root, 'release/win-unpacked/resources/app.asar/out/main/index.js') : join(root, 'out/main/index.js'))
