// D185 主流程。复用 walkthrough 的独立 userData、界面建书、截图和失败记录。
module.exports = async function authorFlow({ win, js, wait, clickText, fill, inv, bodyText, shot, step, api, novelId, delay }) {
  const firstTitle = '第一章 雨夜账本'
  const nextTitle = '第二章 失踪的落款'
  const revision = '账本落款处，林晚看见了明天的日期。'
  const endpoint = '/novels/' + novelId + '/chapters'
  let firstChapterId
  const scan = "document.querySelector('[data-testid=consistency-scan]')"
  const scope = '[aria-label="扫描范围"]'
  const hasButton = text => "Array.from(document.querySelectorAll('button')).some(b => b.offsetWidth && !b.disabled && b.textContent.trim() === " + JSON.stringify(text) + ')'
  const checkTitle = title => wait("document.querySelectorAll('.chapter-toolbar').length === 1 && document.querySelector('.chapter-toolbar-title button')?.textContent.trim() === " + JSON.stringify(title))
  const checkFocus = () => wait("document.activeElement?.classList.contains('cm-content')")
  const checkSaved = () => wait("document.querySelector('.chapter-save-status')?.textContent.trim() === '已保存'")
  const checkBlank = async () => {
    await wait("document.querySelector('.chapter-save-status')?.textContent.trim() === '未开始'")
    await wait("document.querySelector('.cm-content')?.textContent.trim() === ''")
    await wait(hasButton('开始手写'))
  }
  const save = async () => {
    await wait("document.querySelector('.chapter-save-status')?.textContent.trim() === '未保存'")
    await js("Array.from(document.querySelectorAll('.chapter-toolbar button')).find(b => b.textContent.trim() === '保存' && !b.disabled).click()")
    await checkSaved()
  }
  const create = async (cta, title, name) => {
    await wait(hasButton(cta))
    await clickText(cta)
    await wait("document.querySelector('[role=dialog] input')?.offsetWidth > 0")
    await fill('[role=dialog] input', title)
    await shot(name)
    await clickText('确定')
    await wait("!document.querySelector('[role=dialog]')")
    await checkTitle(title)
  }
  const scanNow = async expectedScope => {
    const t0 = Date.now()
    const target = 'document.querySelector(' + JSON.stringify(scope) + ')'
    await wait(target + '?.value === ' + JSON.stringify(expectedScope))
    await wait(scan + '?.offsetWidth > 0 && !' + scan + '.disabled')
    await js(scan + ".scrollIntoView({ block: 'nearest' })")
    await js(scan + '.click()')
    await wait("/^重新扫描（\\d+ 条）$/.test(" + scan + '?.textContent.trim()) && !' + scan + '.disabled', 60000)
    const scanMs = Date.now() - t0
    const scanButtonText = await js(scan + '.textContent')
    // 以同一范围的完整报告核对条数，包含界面折叠的提醒。固定短章应始终命中。
    const query = expectedScope === 'chapter' ? '?chapterId=' + encodeURIComponent(firstChapterId) : ''
    const report = await api('/novels/' + novelId + '/consistency/issues' + query)
    if (!Array.isArray(report?.issues) || report.total !== report.issues.length ||
      scanButtonText?.trim() !== '重新扫描（' + report.issues.length + ' 条）') {
      throw Error('扫描数量不符（' + expectedScope + '）按钮显示 ' + scanButtonText +
        '，报告总数 ' + report?.total + '，实际条数 ' + report?.issues?.length)
    }
    if (!report.issues.some(issue => issue.code === 'LENGTH_LOW' && issue.chapterId === firstChapterId)) {
      throw Error('扫描未命中第一章的短章提醒（' + expectedScope + '）')
    }
    return { scanMs, scanButtonText, scanScope: expectedScope, issueCount: report.total }
  }
  const switchScope = async value => {
    await fill(scope, value)
    await wait(scan + "?.textContent.trim() === '扫描一致性问题'")
    return scanNow(value)
  }
  const assertNoNext = async () => {
    if (await js(hasButton('新建下一章') + ' || ' + hasButton('打开下一章'))) throw Error('旧报告仍可进入下一章')
  }

  await step('新建第一章（对话框）', async () => {
    await create('新建第一章', firstTitle, '08-chapter-dialog')
    const { chapters } = await api(endpoint)
    if (chapters.length !== 1 || chapters[0].title !== firstTitle) throw Error('首次创建未恰好写入一章')
    firstChapterId = chapters[0].id
    if (!Number.isSafeInteger(firstChapterId) || firstChapterId < 1) throw Error('缺少第一章的有效编号')
    return { chapterId: firstChapterId, chapters: chapters.length }
  })

  await step('章节执行页·首章自动打开', async () => {
    await checkBlank()
    await wait("document.body.textContent.includes('本章还没有任务单')")
    await shot('09-chapter-blank')
    return { inv: await inv(), screenText: await bodyText(600) }
  })

  await step('开始手写并保存', async () => {
    await clickText('开始手写')
    await checkFocus()
    await win.webContents.insertText('雨夜的旧书店里，林晚看见账本上的字迹在蠕动。\n\n“这是什么？”她喃喃自语。门外的脚步声停了。')
    await wait("document.querySelector('.cm-content')?.textContent.includes('雨夜的旧书店')")
    await save()
    await wait(hasButton('检查正文'))
    await shot('10-editor-written')
    return { inv: await inv() }
  })

  await step('检查正文·本章一致性', async () => {
    await clickText('检查正文')
    await wait(scan + "?.textContent.trim() === '扫描一致性问题'")
    await shot('11-check-tab')
    const result = await scanNow('chapter')
    await wait(hasButton('新建下一章'))
    await shot('12-check-issues')
    return { ...result, screenText: await bodyText(1800) }
  })

  await step('回到正文修改·保存后重扫', async () => {
    await clickText('回到正文修改')
    await checkFocus()
    await win.webContents.insertText(revision)
    await wait("document.querySelector('.cm-content')?.textContent.includes(" + JSON.stringify(revision) + ')')
    await assertNoNext()
    await save()
    await wait("document.body.innerText.includes('正文已修改')")
    await assertNoNext()
    await shot('12a-revised')
    const result = await scanNow('chapter')
    await wait(hasButton('新建下一章'))
    return result
  })

  await step('检查页签·全书扫描', async () => {
    const result = await switchScope('book')
    await assertNoNext()
    await shot('13-check-book-scan')
    return { ...result, bookScanMs: result.scanMs }
  })

  await step('新建下一章·第一章修订落库', async () => {
    const result = await switchScope('chapter')
    await create('新建下一章', nextTitle, '13a-next-dialog')
    await checkBlank()
    const { chapters } = await api(endpoint)
    if (chapters.length !== 2 || chapters[0].title !== firstTitle || chapters[1].title !== nextTitle) throw Error('新章顺序或数量不符')
    const { chapter } = await api(endpoint + '/' + chapters[0].id)
    const second = await api(endpoint + '/' + chapters[1].id)
    if (!chapter.content.includes('雨夜的旧书店') || !chapter.content.includes(revision) || second.chapter.content) throw Error('原稿或修订未保存，或新章混入正文')
    await shot('13b-next-empty')
    return { ...result, firstId: chapter.id, secondId: second.chapter.id, revised: true }
  })

  await step('重开首章·打开已有下一章', async () => {
    await js("Array.from(document.querySelectorAll('.workspace-resource .list-item')).find(el => el.offsetWidth && el.textContent.includes('第一章 雨夜账本')).click()")
    await checkTitle(firstTitle)
    await checkSaved()
    await wait("document.querySelector('.cm-content')?.textContent.includes(" + JSON.stringify(revision) + ')')
    await clickText('检查正文')
    await wait(scan + "?.textContent.trim() === '扫描一致性问题'")
    const result = await scanNow('chapter')
    await wait(hasButton('打开下一章'))
    await shot('13c-open-next')
    await clickText('打开下一章')
    await checkTitle(nextTitle)
    await checkBlank()
    if ((await api(endpoint)).chapters.length !== 2) throw Error('已有下一章时重复创建')
    return { ...result, count: 2 }
  })

  await step('窄屏·同时操作正文与书级对话', async () => {
    try {
      win.setContentSize(960, 720)
      // 分栏模式里助手常驻，不能靠打开抽屉遮住正文来通过这一步。
      const split = `Math.abs(innerWidth - 960) <= 1 && Math.abs(innerHeight - 720) <= 1
        && getComputedStyle(document.querySelector('.workspace-backdrop')).getPropertyValue('--workspace-layout').trim() === 'split'
        && document.querySelector('.workspace-assistant')?.offsetWidth > 0
        && !document.querySelector('.chapter-editor-column').closest('[inert]')
        && !document.querySelector('[aria-modal=true]')`
      await wait(split)
      await clickText('开始手写')
      await checkFocus()
      await win.webContents.insertText('第二章草稿')
      await save()
      await wait(split)
      await wait("document.querySelector('.workspace-chat summary')?.offsetWidth > 0")
      await js("document.querySelector('.workspace-chat summary').click()")
      const chat = '.workspace-chat input'
      await wait("document.querySelector('.workspace-chat input')?.offsetWidth > 0")
      await delay(280)
      const metrics = await js('(' + measureVisibility.toString() + ')()')
      if (!metrics.editor.usable || !metrics.chat.usable) throw Error('控件被遮挡或尺寸不足 ' + JSON.stringify(metrics))
      await js("document.querySelector('.workspace-chat input').focus()")
      await win.webContents.insertText('请梳理本书线索')
      await wait("document.querySelector('.workspace-chat input')?.value === '请梳理本书线索'")
      await js("document.querySelector('.cm-content').focus()")
      await checkFocus()
      await win.webContents.insertText('林晚收起账本。')
      await save()
      await wait("document.querySelector('.cm-content')?.textContent.includes('林晚收起账本')")
      await wait("document.querySelector('.workspace-chat input')?.value === '请梳理本书线索'")
      await wait(split)
      await shot('13d-editor-chat-narrow')
      await fill(chat, '')
      await js("document.querySelector('.workspace-chat summary').click()")
      return metrics
    } finally {
      win.setSize(1500, 960)
      await delay(350)
    }
  })
}

// 浏览器内执行。裁切到祖先滚动区域和窗口，再验证命中点落在实际控件。
function measureVisibility() {
  const measure = (selector, minWidth, minHeight) => {
    const el = document.querySelector(selector)
    const rect = el.getBoundingClientRect()
    let left = Math.max(rect.left, 0)
    let right = Math.min(rect.right, innerWidth)
    let top = Math.max(rect.top, 0)
    let bottom = Math.min(rect.bottom, innerHeight)
    for (let p = el.parentElement; p; p = p.parentElement) {
      const bounds = p.getBoundingClientRect()
      const style = getComputedStyle(p)
      if (style.overflowX !== 'visible') { left = Math.max(left, bounds.left); right = Math.min(right, bounds.right) }
      if (style.overflowY !== 'visible') { top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom) }
    }
    const width = Math.floor(right - left)
    const height = Math.floor(bottom - top)
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
    return { width, height, hit: hit?.className ?? '', usable: width >= minWidth && height >= minHeight && el.contains(hit) }
  }
  return { width: innerWidth, height: innerHeight, editor: measure('.cm-content', 220, 110), chat: measure('.workspace-chat input', 110, 18) }
}
