// 独立 D184 严格走查。E2E_PACKAGED=1 时加载 win-unpacked 内的 app.asar。
// 数据与截图都写入新建的 release/settle-flow-*。仅在本机动态端口响应模型请求。
const { app, BrowserWindow } = require('electron')
const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const { captureWithRetry } = require('./capture.cjs')
const { loopback, seed, original, other, revised, quote, kinds, payloads } = require('./settle-fixture.cjs')

const root = join(__dirname, '../..')
const packaged = process.env.E2E_PACKAGED === '1'
mkdirSync(join(root, 'release'), { recursive: true })
const data = mkdtempSync(join(root, 'release/settle-flow-'))
app.setPath('userData', data)
app.setPath('sessionData', data)
for (const key of ['ELECTRON_RENDERER_URL', 'PORTABLE_EXECUTABLE_DIR', 'AI_NOVEL_ALLOW_PLAINTEXT', 'AI_NOVEL_RESTORE_SOURCE', 'AI_NOVEL_RESTORE_OUTPUT']) {
  delete process.env[key]
}
process.env.AI_NOVEL_PORT = '0'
process.env.AI_NOVEL_USER_DATA = data
BrowserWindow.prototype.show = function () {}
const steps = []
const errors = []
let started = false
let finished = false
let mock
let phase = '启动'
const timer = setTimeout(() => finish(1, '走查超时'), 180000)
function finish(code, message) {
  if (finished) return
  finished = true
  clearTimeout(timer)
  mock?.close()
  const report = { code, message, phase, data, packaged, steps, requests: mock?.requests ?? [], errors }
  writeFileSync(join(data, 'evidence.json'), JSON.stringify(report, null, 2), 'utf8')
  console.log(JSON.stringify({ code, message, phase, data, steps: steps.length, requests: report.requests.length }))
  require('./finish-desktop.cjs').finishDesktop(app, BrowserWindow, code)
}
async function poll(test, label, timeout = 15000) {
  const start = Date.now()
  do {
    const result = await test()
    if (result) return result
    await delay(155)
  } while (Date.now() - start < timeout)
  throw Error('等待超时 · ' + label)
}

async function run(win) {
  const wc = win.webContents
  wc.setBackgroundThrottling(false)
  win.setSize(1500, 960)
  const js = code => wc.executeJavaScript(code)
  const shot = async name => {
    await delay(250)
    const { image } = await captureWithRetry(() => wc.capturePage(undefined, { stayHidden: true, stayAwake: true }))
    writeFileSync(join(data, name + '.png'), image.toPNG())
  }
  const testId = name => '[data-testid="settle-' + name + '"]'
  const item = (id, child) => testId('item-' + id) + (child ? ' ' + testId(child) : '')
  const query = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const present = selector => js('Boolean(' + query(selector) + '?.getClientRects().length)')
  const visible = selector => poll(() => present(selector), selector)
  const read = selector => js(query(selector) + '?.innerText?.trim() ?? ""')
  const checked = selector => js(query(selector) + '?.checked')
  const click = async selector => {
    await poll(() => js('Boolean(' + query(selector) + '?.getClientRects().length && !' + query(selector) + '.disabled)'), '可用控件 ' + selector)
    const hit = await js('(() => { const el = ' + query(selector) + ';' +
      'el.scrollIntoView({block:"center",behavior:"instant"}); const r=el.getBoundingClientRect();' +
      'const top=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);' +
      'if(!top || !(el.contains(top)||top.closest("label")?.control===el)) return false;' +
      'el.click();return true })()')
    assert.ok(hit, '控件被遮挡 ' + selector)
    await delay(90)
  }
  const status = async value => {
    const sel = testId('status')
    await visible(sel)
    const actual = await js('(() => {const el = ' + query(sel) + '; el.value=' + JSON.stringify(value) + ';' +
      'el.dispatchEvent(new Event("change",{bubbles:true}));return el.value})()')
    assert.equal(actual, value, '缺少状态 ' + value)
    await poll(() => js(query(sel) + '.value === ' + JSON.stringify(value)), '筛选 ' + value)
  }
  const step = async (name, fn) => {
    phase = name
    const start = Date.now()
    const evidence = await fn()
    steps.push({ name, ok: true, ms: Date.now() - start, requests: mock.requests.length, ...evidence })
  }

  try {
    mock = await loopback()
    const cfg = await poll(() => js('(async()=>{const ns=window.novelStudio; const base=await ns?.getServerUrl();' +
      'return base && ns?.serverToken ? {base,token:ns.serverToken} : null})()'), '本机服务', 30000)
    assert.match(cfg.base, /^http:\/\/127\.0\.0\.1:\d+\/api$/)
    assert.equal(app.getPath('userData'), data)
    const api = async (path, method = 'GET', body) => {
      const response = await fetch(cfg.base + path, {
        method, redirect: 'error', headers: { 'Content-Type': 'application/json', 'X-App-Token': cfg.token },
        ...(body !== undefined && { body: JSON.stringify(body) })
      })
      if (!response.ok) throw Error(method + ' ' + path + ' HTTP ' + response.status)
      return response.json()
    }
    await step('首启跳过配置', async () => {
      const press = label => poll(() => js('(() => {const b=[...document.querySelectorAll("button")].find(el=>' +
        'el.getClientRects().length && el.textContent.includes(' + JSON.stringify(label) + ')); if(!b)return false; b.click();return true})()'), label)
      await press('下一步')
      await press('先跳过')
      await poll(() => js('document.body.innerText.includes("我的书架")'), '书架')
    })
    let book
    await step('隔离数据和本机模拟供应商', async () => {
      book = await seed(api, mock, data)
      return { novelId: book.id, target: book.chapterId, unselected: book.controlId }
    })
    const chapter = testId('chapter-' + book.chapterId)
    const control = testId('chapter-' + book.controlId)
    const selected = () => js('[...document.querySelectorAll(' +
      JSON.stringify('[data-testid^="settle-llm-"]:checked') + ')].map(el => el.dataset.testid.slice(11)).sort()')
    const selectChapter = async () => {
      await visible(chapter)
      if (!(await checked(chapter))) await click(chapter)
      assert.equal(await checked(chapter), true)
      assert.equal(await checked(control), false)
    }
    const extract = async (count, model) => {
      const estimate = await read(testId('estimate'))
      assert.match(estimate, model ? /(^|\D)2(\D|$)/ : /(^|\D)0(\D|$)/)
      await click(testId('run'))
      const run = await poll(async () => {
        const list = await book.runs()
        if (list.length < count) return false
        assert.equal(list.length, count, '重复提交提取任务')
        const current = list.reduce((a, b) => a.id > b.id ? a : b)
        assert.notEqual(current.status, 'failed', '服务端提取失败')
        return current.status === 'done' && current
      }, '新任务完成', 30000)
      assert.deepEqual(run.scope.chapterIds, [book.chapterId])
      assert.equal(run.total, 1)
      assert.equal(run.done, 1)
      assert.equal(run.progress.failed?.length ?? 0, 0)
      await visible(testId('progress') + '[data-status="done"]')
      const rows = await book.candidates(run.id)
      assert.ok(rows.length && rows.every(c => c.chapterId === book.chapterId && c.status === 'pending'))
      const summary = rows.find(c => c.kind === 'chapter_summary')
      assert.ok(summary, '缺少摘要候选')
      assert.equal(mock.requests.length, model ? 2 : 0)
      return { run, summary, rows, evidence: { runId: run.id, count: rows.length, estimate, candidate: summary.id } }
    }
    const preview = async (c, adopted = false, before = '') => {
      await visible(item(c.id, 'preview'))
      if (!(await present(item(c.id, 'diff')))) await click(item(c.id, 'preview'))
      await visible(item(c.id, 'diff'))
      await visible(item(c.id, 'evidence'))
      const panel = item(c.id, 'diff')
      const diff = await read(panel)
      const evidence = await read(item(c.id, 'evidence'))
      assert.equal(evidence, c.evidenceQuote, '预览应保留逐字原文')
      const left = panel + ' .settle-comparison > div:first-child'
      const right = panel + ' .settle-after'
      assert.equal(await read(left + ' .muted'), adopted ? '采纳前' : '当前内容')
      assert.equal(await read(right + ' .muted'), adopted ? '采纳时写入' : '采纳后')
      assert.equal(await read(left + ' .settle-text'), before || '暂无内容')
      const heading = await read(panel + ' strong')
      if (c.kind === 'timeline_event') {
        assert.equal(heading, ['时间线', c.payload.timeRef, c.payload.title, '新增'].join(' · '))
        assert.equal(await read(right + ' .settle-text'), c.payload.content)
      } else {
        assert.equal(c.kind, 'chapter_summary')
        assert.match(heading, /章节摘要 · 更新$/)
        assert.equal(await read(right + ' .settle-text'), c.payload.summary)
      }
      return { diff, evidence }
    }

    await step('分卷页展开，默认不预选章节或模型', async () => {
      await js('location.hash = ' + JSON.stringify('/novels/' + book.id + '?tab=volumes'))
      await visible(testId('toggle'))
      assert.equal(await js('Boolean(' + query(testId('panel')) + ')'), false)
      await click(testId('toggle'))
      await visible(testId('panel'))
      await visible(control)
      await visible(chapter)
      assert.equal(await checked(control), false)
      assert.equal(await checked(chapter), false)
      assert.equal(await js(query(testId('run')) + '.disabled'), true)
      assert.deepEqual(await selected(), [])
      await selectChapter()
      await shot('01-local-scope')
    })
    let local
    await step('单章本地提取，核对摘要预览和证据', async () => {
      local = await extract(1, false)
      assert.ok(original.includes(local.summary.evidenceQuote))
      const details = await preview(local.summary)
      assert.equal((await book.read(book.chapterId)).summary, '')
      await shot('02-preview')
      return { ...local.evidence, ...details }
    })
    const candidateId = local.summary.id
    const decision = (status, candidate = local.summary) => poll(async () => {
      const rows = await book.candidates(candidate.runId)
      const row = rows.find(c => c.id === candidate.id)
      return row?.status === status && row
    }, '候选状态 ' + status)
    await step('界面采纳，独立核对入库后的摘要及原稿', async () => {
      await click(item(candidateId, 'adopt'))
      await decision('adopted')
      const saved = await book.read(book.chapterId)
      assert.equal(saved.summary, local.summary.payload.summary)
      assert.equal(saved.content, original)
      await status('adopted')
      await preview(local.summary, true)
      await shot('03-adopted')
    })
    await step('撤销采纳还原摘要，候选回到待确认', async () => {
      await click(item(candidateId, 'undo'))
      await decision('pending')
      const saved = await book.read(book.chapterId)
      assert.equal(saved.summary, '')
      assert.equal(saved.content, original)
      await status('pending')
      await visible(item(candidateId))
      await shot('04-undone')
    })
    await step('另一次保存修改正文，旧证据失效且不能采纳', async () => {
      await status('adopted')
      await poll(async () => !(await present(item(candidateId))), '切换到已采纳')
      await book.revise()
      await status('pending')
      await visible(item(candidateId))
      if (!(await present(item(candidateId, 'blocked')))) await click(item(candidateId, 'preview'))
      await visible(item(candidateId, 'blocked'))
      const reason = await read(item(candidateId, 'blocked'))
      assert.ok(reason, '阻止采纳时需要清晰原因')
      const adopt = item(candidateId, 'adopt')
      assert.ok(!(await present(adopt)) || await js(query(adopt) + '.disabled'), '失效证据仍可采纳')
      await decision('pending')
      const saved = await book.read(book.chapterId)
      assert.equal(saved.summary, '')
      assert.equal(saved.content, revised)
      await shot('05-stale')
      return { reason }
    })
    await step('重提新正文，仍为零模型请求', async () => {
      await selectChapter()
      assert.deepEqual(await selected(), [])
      const fresh = await extract(2, false)
      assert.notEqual(fresh.summary.id, candidateId)
      assert.equal(fresh.summary.evidenceQuote, quote)
      const details = await preview(fresh.summary)
      await visible(item(fresh.summary.id, 'adopt') + ':enabled')
      await shot('06-renewed')
      return { ...fresh.evidence, ...details }
    })
    const previous = '作者保留的旧摘要，正等待核对新线索。'
    let modelResult
    await step('外部改稿后旧选择被拒绝，未建任务且未发送正文', async () => {
      await book.editSummary(previous)
      assert.equal((await book.read(book.chapterId)).summary, previous)
      await selectChapter()
      for (const kind of kinds) await click(testId('llm-' + kind))
      assert.deepEqual(await selected(), [...kinds].sort())
      await click(testId('run'))
      await poll(() => js('document.body.innerText.includes("正文或提取范围已变化")'), '范围变化提示')
      await poll(async () => !(await checked(chapter)) && await present(testId('run') + ':disabled'), '清除过期选择')
      assert.equal((await book.runs()).length, 2)
      assert.equal(mock.requests.length, 0)
      assert.match(await read(testId('estimate')), /预计调用 AI 0 次/)
      await shot('07-stale-scope')
    })
    await step('重新核对后单章选两类模型，预计与实际请求均为两次', async () => {
      await selectChapter()
      assert.deepEqual(await selected(), [...kinds].sort())
      await shot('07-model-estimate')
      const result = await extract(3, true)
      modelResult = result
      assert.equal(result.run.progress.llm.used, 2)
      assert.equal(result.run.progress.llm.degraded, 0)
      assert.ok(mock.requests.every(req => req.valid && req.correctScope))
      assert.deepEqual(mock.requests.map(req => req.kind).sort(), [...kinds].sort())
      for (const kind of kinds) {
        const row = result.rows.find(c => c.kind === kind && c.evidenceQuote === quote)
        assert.deepEqual(row?.payload, payloads[kind])
      }
      const current = await book.read(book.chapterId)
      const untouched = await book.read(book.controlId)
      assert.equal(current.summary, previous)
      assert.equal(current.content, revised)
      assert.equal(untouched.content, other)
      assert.equal(untouched.summary, '')
      await shot('08-model-result')
      assert.equal(mock.requests.length, 2)
      return { ...result.evidence, used: result.run.progress.llm.used }
    })
    const intact = async summary => {
      const current = await book.read(book.chapterId)
      const control = await book.read(book.controlId)
      assert.equal(current.summary, summary)
      assert.equal(current.content, revised)
      assert.equal(control.content, other)
      assert.equal(control.summary, '')
      assert.equal(mock.requests.length, 2)
    }
    const event = modelResult.rows.find(c => c.kind === 'timeline_event' && c.evidenceQuote === quote)
    const baseline = book.timeline()
    await step('新增时间线，核对前后栏、实际写入和采纳记录', async () => {
      const details = await preview(event)
      await shot('09-event-preview')
      await click(item(event.id, 'adopt'))
      const row = await decision('adopted', event)
      assert.equal(row.targetType, 'timeline_event')
      assert.ok(row.targetId > 0)
      assert.deepEqual(book.timeline(), [...baseline, { id: row.targetId, chapterId: book.chapterId, ...payloads.timeline_event }])
      await intact(previous)
      await status('adopted')
      await preview(event, true)
      await shot('10-event-adopted')
      return { candidate: event.id, targetId: row.targetId, ...details }
    })
    await step('撤销新增时间线，保留原有资料和两章正文', async () => {
      await click(item(event.id, 'undo'))
      await decision('pending', event)
      assert.deepEqual(book.timeline(), baseline)
      await intact(previous)
      await status('pending')
      await visible(item(event.id))
      await shot('11-event-undone')
    })
    const summary = modelResult.summary
    await step('更新非空摘要，核对采纳前后栏和写入记录', async () => {
      const details = await preview(summary, false, previous)
      await shot('12-summary-preview')
      await click(item(summary.id, 'adopt'))
      await decision('adopted', summary)
      await intact(summary.payload.summary)
      await status('adopted')
      await preview(summary, true, previous)
      await shot('13-summary-adopted')
      return { candidate: summary.id, ...details }
    })
    await step('作者手改后撤销受到阻止，保留最新摘要和原稿', async () => {
      const edited = '作者复核后补记，钥匙刻痕朝向渡口。'
      await book.editSummary(edited)
      await intact(edited)
      const undo = item(summary.id, 'undo')
      await click(undo)
      await visible(item(summary.id, 'blocked'))
      const reason = await read(item(summary.id, 'blocked'))
      assert.match(reason, /资料已修改.*保留最新内容.*不能自动撤销/)
      assert.equal(await js(query(undo) + '?.disabled'), true)
      await decision('adopted', summary)
      await intact(edited)
      assert.deepEqual(book.timeline(), baseline)
      await shot('14-protect-manual-edit')
      return { candidate: summary.id, reason }
    })
    assert.equal(errors.length, 0, '渲染进程存在错误')
    finish(0, 'D184 走查通过')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    steps.push({ name: phase, ok: false, error: message })
    try { await shot('failure') } catch { /* 优先保留原始失败原因 */ }
    finish(1, message)
  }
}

app.on('browser-window-created', (_, win) => {
  win.webContents.on('console-message', (_, level, message) => {
    const detail = _.details ?? (typeof level === 'object' ? level : null)
    const severity = detail?.level ?? level
    if ((severity === 'error' || Number(severity) >= 3) && errors.length < 15) {
      errors.push(String(detail?.message ?? message).slice(0, 300))
    }
  })
  win.webContents.on('did-finish-load', () => {
    if (started) return
    started = true
    run(win).catch(error => finish(1, error.message))
  })
})
require(packaged ? join(root, 'release/win-unpacked/resources/app.asar/out/main/index.js') : join(root, 'out/main/index.js'))
