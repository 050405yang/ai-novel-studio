'use strict'
const assert = require('node:assert/strict')

module.exports = async ({ win, js, wait, show, visible, shot, delay, cards, step, keyboard, samples, practice }) => {
  const { openPractice, checkCard, layout, practiceControls, value } = practice
  const { key, activate, reach, palette } = keyboard
  const nav = 'button.nav-item'
  const tab = '.workspace-tabs [role=tab]'
  const item = '.workspace-resource .list-item[role=button]'
  const editor = '.chapter-workspace .chapter-editor-surface .cm-content'
  const target = cards.find(card => card.stage === '构思' && card.genre === '悬疑')

  const read = async sample => {
    await wait(sample.title + ' 原稿与已保存状态', () => js((selector, title, expected) => {
      const el = document.querySelector(selector)
      const current = document.querySelector('.workspace-resource .list-item.active')
      return el?.offsetWidth && current?.textContent.includes(title) &&
        document.querySelector('.chapter-save-status')?.textContent.includes('已保存') &&
        [...el.querySelectorAll('.cm-line')].map(line => line.textContent).join('\n') === expected
    }, editor, sample.title, sample.text))
    await show('practice-open')
  }

  async function alongside(sample) {
    await read(sample)
    await reach('[data-testid=practice-stage]')
    const result = await js(selector => {
      const edit = document.querySelector(selector)
      const body = edit.closest('.chapter-editor-surface').getBoundingClientRect()
      const card = document.querySelector('[data-testid=practice-stage]')
      const controls = card.getBoundingClientRect()
      const hit = (el, rect) => el.contains(document.elementFromPoint(
        (rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2))
      const line = edit.querySelector('.cm-line')
      return {
        editor: hit(edit, line.getBoundingClientRect()), practice: hit(card, controls),
        sideBySide: body.right <= controls.left + 1, width: innerWidth, height: innerHeight
      }
    }, editor)
    assert(result.editor && result.practice && result.sideBySide, '打开练习后正文或控件被遮挡')
    return result
  }

  await step('侧栏进入正文与助手键盘操作', async () => {
    await activate(nav, '章节执行')
    await read(samples[0])
    await reach(tab, '写作', true)
    const tabs = []
    for (const [press, label] of [['ArrowRight', '检查'], ['ArrowRight', '版本'], ['ArrowLeft', '检查'], ['ArrowLeft', '写作']]) {
      await key(press)
      await wait('键盘切页签 ' + label, () => js((selector, label) => {
        const focused = document.activeElement
        return focused?.matches(selector) && focused.getAttribute('aria-selected') === 'true' && focused.textContent === label
      }, tab, label))
      tabs.push(label)
    }
    await activate('[data-testid=practice-open]')
    await show('practice-card')
    assert.equal(await value('practice-stage'), '写章')
    await palette()
    await read(samples[0])
    return { tabs, defaultStage: '写章', palette: true }
  })

  await step('练习和正文同时可用并往返切章', async () => {
    const selected = await checkCard(target)
    const wide = await layout(practiceControls)
    const first = await alongside(samples[0])
    await shot('08-chapter', 'practice-card')
    const visits = []
    for (const [index, press] of [[1, 'Enter'], [0, 'Space']]) {
      const sample = samples[index]
      await activate(item, sample.title, press)
      await read(sample)
      // 先记录切章结果，再重新操作，防止把脚本补填的状态误记为程序保留。
      const expanded = await visible('practice-card')
      const kept = expanded && await value('practice-stage') === target.stage && await value('practice-genre') === target.genre
      await openPractice()
      await checkCard(target)
      visits.push({ chapter: sample.id, press, expanded, kept, ...await alongside(sample) })
      if (index === 1) await shot('09-chapter-two', 'practice-card')
    }
    return { selected, wide, first, visits, retained: visits.every(visit => visit.kept) }
  })

  await step('窄窗口打开和关闭助手', async () => {
    win.setSize(1024, 720)
    await wait('窄窗口并排', () => js(() => innerWidth <= 1024 &&
      document.querySelector('[data-open-side=chapters]')?.offsetWidth &&
      document.querySelector('.workspace-assistant')?.offsetWidth &&
      !document.querySelector('.chapter-editor-column')?.inert))
    await delay(200)
    await openPractice()
    const selected = await checkCard(cards.find(card => card.stage === '写章' && card.genre === '现实'))
    const narrow = await layout(practiceControls)
    assert(narrow.width <= 1024)
    const both = await alongside(samples[0])
    await shot('10-chapter-narrow', 'practice-card')
    // 单独压缩测试窗口，验证更窄容器的抽屉和键盘焦点。产品最小窗口尺寸保持不变。
    win.setMinimumSize(600, 500)
    win.setSize(680, 720)
    const trigger = '[data-open-side=assistant]'
    await wait('抽屉入口', () => js(selector => innerWidth <= 680 &&
      document.querySelector(selector)?.offsetWidth && !document.querySelector('.workspace-assistant')?.offsetWidth, trigger))
    await activate(trigger, '助手')
    await wait('助手抽屉', () => js(() =>
      document.querySelector('.workspace-side[data-side=assistant][role=dialog][aria-modal=true]')?.contains(document.activeElement) &&
      document.querySelector('.chapter-editor-column')?.inert))
    await show('practice-card')
    assert.equal(await value('practice-genre'), '现实')
    await reach('[data-testid=practice-open]', '', true)
    await key('Escape')
    await wait('Esc 关闭助手并回焦', () => js(selector => !document.querySelector('.chapter-workspace')?.dataset.panel &&
      !document.querySelector('.workspace-assistant')?.offsetWidth && !document.querySelector('.chapter-editor-column')?.inert &&
      document.activeElement === document.querySelector(selector), trigger))
    win.setMinimumSize(900, 600)
    win.setSize(1500, 960)
    await wait('恢复宽窗口', () => js(() => innerWidth > 1300))
    await read(samples[0])
    return { selected, narrow, ...both, escaped: true }
  })

  await step('离开编辑器回到写作统计', async () => {
    await activate(nav, '写作统计')
    await show('golden-result')
    await wait('正文编辑器卸载', () => js(selector => !document.querySelector(selector), editor))
    await shot('11-return', 'golden-result')
    return { viaSidebar: true }
  })
}
