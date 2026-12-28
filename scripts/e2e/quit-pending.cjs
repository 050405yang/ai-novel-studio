// 仅在 quit-flow 的隔离书架使用。复用真实关窗、菜单退出与停服断言。
const assert = require('node:assert/strict')

// 传入渲染页执行。只暂停当前样章的首份冲突副本，放行后仍由本地服务实际落库。
function installVersionProbe(endpoint, note) {
  const original = window.fetch
  let resume
  let intercepted = false
  window.__versionProbe = {
    get waiting() { return !!resume },
    release() {
      if (!resume) throw Error('冲突副本未挂起')
      const wake = resume
      resume = undefined
      wake()
    },
    restore() {
      window.fetch = original
      delete window.__versionProbe
      if (resume) resume()
    }
  }
  window.fetch = async (target, init = {}) => {
    const url = typeof target === 'string' ? target : target.url || String(target)
    if (url.split('?')[0] === endpoint && init.method === 'POST' &&
        typeof init.body === 'string' && JSON.parse(init.body).note === note) {
      if (resume) throw Error('冲突草稿副本重复提交')
      if (!intercepted) {
        intercepted = true
        await new Promise(resolve => { resume = resolve })
      }
    }
    return original.call(window, target, init)
  }
}

module.exports = async function checkPending({
  js, wait, editor, status, type, save, api, a, base, closeWindow, quitMenu, rejectClose, complete, begin
}) {
  const q = JSON.stringify
  const events = 'window.__draftProbe.events'
  const insert = async (previous, text) => {
    const after = await type(text)
    assert.equal(after.replace(text, ''), previous, '继续输入时原稿发生变化')
    return after
  }
  async function saving(name, close, mark, extra) {
    begin(name)
    const start = await js(events + '.length')
    await js('window.__draftProbe.set("hold")')
    const draft = await insert(a.content, mark)
    await save()
    await wait(events + '[' + start + ']?.type === "hold" && ' + status + ' === "保存中…"', '保存请求挂起')
    await rejectClose(close, draft, a.content)
    const after = await insert(draft, extra)
    assert.equal(await js(status), '保存中…')
    assert.equal(await a.read(), a.content, '挂起期间服务端正文被更改')
    await js('window.__draftProbe.release()')
    await wait(status + ' === "已保存"', '挂起期间的输入自动补存')
    const writes = await js(events + '.slice(' + start + ')')
    assert.deepEqual(writes.map(e => e.type), ['hold', 'reply', 'online', 'reply'], '两次保存必须串行且无重复')
    assert.ok(writes.every(e => e.book === a.route && (e.type !== 'reply' || e.status === 200)))
    assert.equal(writes[0].op, writes[1].op)
    assert.equal(writes[2].op, writes[3].op)
    assert.notEqual(writes[0].op, writes[2].op)
    assert.deepEqual([writes[0].size, writes[2].size], [draft.length, after.length])
    await complete(name, after)
  }

  const versions = a.path + '/versions'
  const note = '人工草稿：并发冲突保留'
  const copies = async () => (await api(versions)).versions.filter(v => v.note === note)
  const button = 'document.querySelector("button.toolbar-conflict")'
  const enabled = button + '?.disabled === false'
  async function conflict(name, close, mark, extra, other) {
    begin(name)
    const remote = a.content + other
    const prior = new Set((await copies()).map(v => v.id))
    const added = async () => (await copies()).filter(v => !prior.has(v.id))
    await api(a.path, 'PATCH', { content: remote, expectedContent: a.content, operationId: 'quit-conflict-' + prior.size })
    const start = await js(events + '.length')
    const draft = await insert(a.content, mark)
    await save()
    await wait(status + ' === "保存失败" && ' + enabled, '提示真实正文冲突')
    assert.equal(await js(events + '.slice(' + start + ').some(e => e.type === "reply" && e.status === 409)'), true)
    await js('(' + installVersionProbe.toString() + ')(' + q(base + versions) + ',' + q(note) + ')')
    try {
      await js(button + '.click()')
      await wait('window.__versionProbe.waiting && ' + button + '?.disabled === true', '冲突草稿副本挂起')
      await rejectClose(close, draft, remote)
      const after = await insert(draft, extra)
      assert.equal(await js('window.__versionProbe.waiting'), true)
      assert.equal((await added()).length, 0, '挂起时副本不应提前落库')
      await js('window.__versionProbe.release()')
      await wait(enabled + ' && document.body.textContent.includes("检测到新的输入，未替换当前正文")', '副本完成后保留新增输入')
      assert.equal(await js(editor + '.textContent'), after)
      assert.equal(await a.read(), remote)
      const first = await added()
      assert.equal(first.length, 1)
      assert.equal((await api(versions + '/' + first[0].id)).version.content, draft, '第一份副本不是初始草稿')
      await js(button + '.click()')
      await wait('!' + button + ' && ' + status + ' === "已保存" && ' + editor + '?.textContent === ' + q(remote), '再次处理后载入最新正文')
      const both = await added()
      assert.equal(both.length, 2)
      assert.ok(both.some(v => v.id === first[0].id), '原有副本被覆盖')
      const second = both.find(v => v.id !== first[0].id)
      assert.ok(second)
      assert.equal((await api(versions + '/' + second.id)).version.content, after, '第二份副本未完整保留新输入')
      await complete(name, remote)
    } finally {
      await js('window.__versionProbe.restore()')
    }
  }
  await saving('保存挂起时拒绝关窗并补存新输入', closeWindow, '灯芯忽然亮了。', '灯下多了一个影子。')
  await saving('保存挂起时拒绝菜单退出并补存新输入', quitMenu, '她拉开门。', '雪地里没有脚印。')
  await conflict('保留冲突副本时拒绝关窗并保护新输入', closeWindow, '井沿还冒着热气。', '她弯下腰。', '雪里传来歌声。')
  await conflict('保留冲突副本时拒绝菜单退出并保护新输入', quitMenu, '是母亲的声音。', '可是母亲已经走了十年。', '她循声望去。')
}
