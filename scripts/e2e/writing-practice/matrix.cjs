'use strict'
const assert = require('node:assert/strict')
const { stages, genres } = require('./contract.cjs')
module.exports = async ({ win, js, wait, show, visible, click, api, shot, delay, basePath, cards, step, report, keyboard }) => {
  const value = id => js(id => document.querySelector('[data-testid="' + id + '"]')?.value, id)
  const checked = id => js(id => document.querySelector('[data-testid="' + id + '"]')?.checked, id)
  const setChecked = async (id, state) => {
    await show(id)
    if (await checked(id) !== state) await click(id)
    await wait(id + ' = ' + state, async () => await checked(id) === state)
  }
  const select = async (id, next) => {
    await show(id)
    if (await value(id) === next) return
    await js((id, target) => {
      const el = document.querySelector('[data-testid="' + id + '"]')
      if (!(el instanceof HTMLSelectElement) || el.disabled) throw Error(id + ' 无法选择')
      el.scrollIntoView({ block: 'nearest', behavior: 'instant' })
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, target)
      el.dispatchEvent(new Event('change', { bubbles: true }))
    }, id, next)
    await wait(id + ' = ' + next, async () => await value(id) === next)
  }
  const openPractice = async () => {
    await show('practice-open')
    if (!await visible('practice-card')) await click('practice-open')
    await show('practice-card')
    await show('practice-stage')
    await show('practice-genre')
  }
  const checkCard = async expected => {
    await select('practice-stage', expected.stage)
    await select('practice-genre', expected.genre)
    await wait('练习 ' + expected.title, () => js(title => document.querySelector('[data-testid=practice-card]')?.innerText.includes(title), expected.title))
    const result = await js(() => {
      const card = document.querySelector('[data-testid=practice-card]')
      const source = card.querySelector('[data-testid=practice-source]')
      return {
        text: card.innerText,
        href: source?.getAttribute('href'),
        target: source?.getAttribute('target'), rel: source?.getAttribute('rel'),
        title: source?.innerText,
        role: card.querySelector('[data-testid=practice-role]')?.innerText,
        visibleLink: source instanceof HTMLAnchorElement && source.offsetWidth > 0,
        overflow: card.scrollWidth - card.clientWidth
      }
    })
    const mark = expected.stage + ' ' + expected.genre
    for (const field of ['title', 'action', 'before', 'after', 'check', 'skipWhen']) {
      assert(result.text.includes(expected[field]), mark + ' 未显示 ' + field)
    }
    assert(result.visibleLink, mark + ' 来源链接不可见')
    assert.equal(result.href, expected.source.url, mark + ' 原文地址错误')
    assert(result.title?.includes(expected.source.title), mark + ' 文章标题不完整')
    assert(result.role?.includes(expected.source.role), mark + ' 指南或作者身份错误')
    assert(result.text.includes(expected.source.byline), mark + ' 未注明署名')
    assert.equal(result.target, '_blank')
    assert(result.rel.includes('noopener') && result.rel.includes('noreferrer'))
    const published = expected.source.published === '未标注' ? '发布日期未标注' : expected.source.published + ' 发布'
    assert(result.text.includes(published) && result.text.includes(expected.source.verified + ' 核对'), mark + ' 来源日期或核对日遗漏')
    assert(result.overflow <= 1, mark + ' 卡片出现横向滚动')
    return { pair: mark, title: expected.title, role: result.role, url: result.href, overflow: result.overflow }
  }
  const layout = async ids => {
    const data = await js(ids => {
      return { width: innerWidth, height: innerHeight, controls: ids.map(id => {
        const el = document.querySelector('[data-testid="' + id + '"]')
        const rect = el.getBoundingClientRect()
        return { id, left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width), overflow: el.scrollWidth - el.clientWidth }
      }) }
    }, ids)
    for (const control of data.controls) {
      if (['practice-open', 'practice-stage', 'practice-genre', 'practice-source', 'golden-conflict', 'golden-power'].includes(control.id)) {
        await keyboard.reach('[data-testid="' + control.id + '"]')
      }
      assert(control.width > 0 && control.left >= -1 && control.right <= data.width + 1, control.id + ' 宽度超出窗口')
      assert(control.overflow <= 1, control.id + ' 内容超出可见区域')
    }
    return data
  }
  const practiceControls = ['practice-open', 'practice-stage', 'practice-genre', 'practice-card', 'practice-source', 'practice-role']
  const diagnosticControls = ['golden-conflict', 'golden-power', 'golden-result']
  const combinations = [[true, true], [false, true], [false, false], [true, false]]
  const key = (conflict, power) => String(+conflict) + String(+power)
  const expected = await step('诊断接口四种组合与原始指标', async () => {
    const all = {}
    let first
    for (const [conflict, power] of combinations) {
      const r = await api(basePath + '/golden-three?expectConflict=' + +conflict + '&expectPower=' + +power)
      if (!first) first = r
      const t = r.thresholdVerdict
      const counts = t.counts
      assert.equal(r.chapters.length, 1)
      assert.equal(r.config.expectConflict, conflict)
      assert.equal(r.config.expectPower, power)
      assert.equal(t.lowDensity, conflict)
      assert(t.density.hits > 0, '样本应含旧规则会计数的感叹号')
      assert.equal(t.density.signalHits, 0)
      assert.equal(t.density.lowSignalDensity, true)
      assert.equal(r.chapters[0].metrics.firstConflictPos.value, null)
      assert.equal(r.chapters[0].goldenFinger, null)
      assert.equal(r.summary.goldenFingerReveal.value, null)
      assert.deepEqual(r.chapters[0].metrics, first.chapters[0].metrics)
      assert.deepEqual(t.density, first.thresholdVerdict.density)
      assert.equal(counts.p1, first.thresholdVerdict.counts.p1 - Number(!conflict))
      assert.equal(counts.p2, first.thresholdVerdict.counts.p2 - Number(!power))
      assert.equal(r.summary.totalIssues, first.summary.totalIssues - Number(!conflict) - Number(!power))
      const issues = r.summary.issues.map(issue => issue.metric)
      assert.equal(issues.includes('firstConflictPos'), conflict)
      assert.equal(issues.includes('goldenFingerReveal'), power)
      all[key(conflict, power)] = { counts, total: r.summary.totalIssues, lowDensity: t.lowDensity, density: t.density, issues }
    }
    return all
  })
  await step('用键盘展开练习、访问来源和切换检查项', async () => {
    assert.equal(await visible('practice-card'), false)
    await keyboard.activate('[data-testid=practice-open]')
    await show('practice-card')
    assert.equal(await value('practice-stage'), '修订')
    const selectors = {
      'opening-range': '[data-testid=opening-check] details:not([open]) > summary',
      'opening-style': '[data-testid=opening-check] [role=radiogroup] input[type=radio]:checked'
    }
    const order = ['practice-stage', 'practice-genre', 'scratch-before', 'scratch-after', 'scratch-fill',
      'practice-source', 'opening-range', 'opening-style', 'golden-conflict', 'golden-power']
    for (const id of order) await keyboard.focused(id, 'Tab', selectors[id])
    await keyboard.focused('golden-conflict', 'Shift+Tab')
    for (const enabled of [false, true]) {
      await keyboard.key('Space')
      await wait('键盘切换冲突检查', async () => await checked('golden-conflict') === enabled)
      await wait('冲突提示随按键改变', () => js(enabled => {
        const panel = document.querySelector('[data-testid=golden-result]')
        return panel && panel.innerText.includes('首冲突位') === enabled
      }, enabled))
    }
    await keyboard.palette()
    return { order, trusted: true, palette: true, defaultStage: '修订' }
  })
  await step('阶段与题材共十五种练习', async () => {
    await openPractice()
    const options = await js(() => ['practice-stage', 'practice-genre'].map(id => Array.from(document.querySelector('[data-testid="' + id + '"]').options).map(o => o.value)))
    assert.deepEqual(options, [stages, genres])
    const verified = []
    for (const card of cards) {
      verified.push(await checkCard(card))
      if (card.stage === '构思' && card.genre === '慢热') await shot('02-idea', 'practice-card')
      if (card.stage === '写章' && card.genre === '悬疑') await shot('03-mystery', 'practice-card')
      if (card.stage === '修订' && card.genre === '言情') await shot('04-revision', 'practice-card')
    }
    assert.equal(new Set(verified.map(c => c.pair)).size, 15)
    const wide = await layout(practiceControls)
    await click('practice-open')
    await wait('卡片收起', async () => !await visible('practice-card'))
    return { verified, wide }
  })
  const observed = async (conflict, power, shotPrefix = '05-switch-') => {
    const keyName = key(conflict, power)
    const current = expected[keyName]
    await setChecked('golden-conflict', conflict)
    await setChecked('golden-power', power)
    await wait('诊断请求 ' + keyName, () => report.diagnosticRequests.some(r => r.status === 200 && (r.conflict ?? '1') === String(+conflict) && (r.power ?? '1') === String(+power)))
    await show('golden-result')
    // 作者默认先看总结，手动展开才会显示优先级和逐章数据。
    const metricsOpen = () => js(() => document.querySelector('[data-testid=golden-result] .opening-check-metrics')?.open)
    if (!await metricsOpen()) {
      await keyboard.activate('[data-testid=golden-result] .opening-check-metrics > summary')
      await wait('展开逐章数据', metricsOpen)
    }
    await show('golden-three-threshold-verdict')
    await wait('诊断计数 ' + keyName, () => js(({ p1, p2 }, total) => {
      const panel = document.querySelector('[data-testid=golden-three-panel]')
      const text = panel.innerText.replace(/\s+/g, '')
      return text.includes('P1' + p1) && text.includes('P2' + p2) && text.includes(total + '项')
    }, current.counts, current.total))
    const ui = await js(() => {
      const panel = document.querySelector('[data-testid=golden-three-panel]')
      return {
        firstConflict: panel.querySelector('[data-testid=golden-result]').innerText.includes('首冲突位'),
        lowDensity: Boolean(panel.querySelector('[data-testid=golden-three-low-density]')?.offsetWidth),
        summary: panel.querySelector('[data-testid=golden-three-summary]')?.innerText,
        issues: panel.querySelector('[data-testid=golden-three-issues]')?.innerText
      }
    })
    assert.equal(ui.firstConflict, conflict)
    assert.equal(ui.summary.includes('特殊能力亮相章'), power)
    assert.equal(ui.lowDensity, current.lowDensity)
    assert.equal((ui.issues || '').includes('未识别到直接冲突'), conflict)
    assert.equal((ui.issues || '').includes('未识别到特殊能力'), power)
    await shot(shotPrefix + keyName, 'golden-result')
    return { key: keyName, ...ui }
  }
  await step('界面切换冲突与能力检查后恢复', async () => {
    const results = []
    for (const pair of combinations) results.push(await observed(...pair))
    const restored = await observed(true, true, '05-restored-')
    assert.deepEqual(restored, results[0])
    return { results, restored: true }
  })
  await step('窄窗口检查控件边界和来源', async () => {
    win.setSize(1024, 720)
    await wait('窄窗口', () => js(() => innerWidth <= 1024))
    await delay(180)
    await openPractice()
    const verified = []
    for (const card of cards) verified.push(await checkCard(card))
    const narrow = await layout([...practiceControls, ...diagnosticControls])
    assert(narrow.width <= 1024)
    await shot('06-narrow-card', 'practice-card')
    await click('practice-open')
    await shot('07-narrow-switch', 'golden-result')
    win.setSize(1500, 960)
    return { narrow, pairs: verified.map(item => item.pair) }
  })
  await wait('宽窗口', () => js(() => innerWidth > 1300))
  return { openPractice, checkCard, layout, practiceControls, value }
}
