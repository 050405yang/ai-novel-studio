// 走查专用。只在全新的空书架建两本单章样书，不创建模型供应商。
const assert = require('node:assert/strict')

async function seed(api) {
  assert.deepEqual((await api('/novels')).novels, [], '拒绝在非空书架写入走查样稿')
  const add = async (title, chapter, content) => {
    const { id } = await api('/novels', 'POST', { title, inspiration: '隔离走查样稿' })
    const route = '/novels/' + id
    await api(route + '/settle/settings', 'PUT', { autoSettle: false })
    const { id: volumeId } = await api(route + '/volumes', 'POST', { title: '第一卷 回潮' })
    const { id: chapterId } = await api(route + '/chapters', 'POST', { volumeId, title: chapter })
    const path = route + '/chapters/' + chapterId
    await api(path, 'PATCH', { content, status: 'written', expectedContent: '', operationId: 'guard-' + id + '-' + chapterId })
    const read = async () => (await api(path)).chapter.content
    assert.equal(await read(), content)
    return { title, chapter, content, route, path, read }
  }
  const a = await add('雪夜封灯', '第一章 烟火', '木窗外落了一场大雪。')
  const b = await add('渡口无人', '第一章 船票', '末班渡船上只剩下一张票。')
  assert.notEqual(a.route, b.route)
  return { a, b }
}

// 传入渲染页执行。仅拦截这两章的保存和预览，保留真实本地服务的版本及幂等校验。
function installDraftProbe(base, books) {
  const original = window.fetch
  const operations = new Map()
  const routes = new Map(books.map(b => [base + b.path, b.route]))
  const previews = new Map(books.map(b => [base + b.route + '/export-preview', b.route]))
  const events = []
  let mode = 'online'
  let wake
  const error = () => new Response(JSON.stringify({ error: '隔离走查模拟保存失败' }), {
    status: 503, headers: { 'Content-Type': 'application/json' }
  })
  window.__draftProbe = {
    events,
    set(value) {
      if (wake) throw Error('已有保存处于等待状态')
      mode = value
    },
    release() {
      if (!wake) throw Error('没有等待中的保存')
      mode = 'online'
      const resume = wake
      wake = undefined
      resume()
    },
    restore() {
      window.fetch = original
      if (wake) wake()
      delete window.__draftProbe
    }
  }
  window.fetch = async (target, init = {}) => {
    const href = typeof target === 'string' ? target : target.url || String(target)
    const url = href.split('?')[0]
    const route = routes.get(url)
    const forward = () => original.call(window, target, init)
    if (previews.has(url)) events.push({ type: 'preview', book: previews.get(url) })
    if (!route || init.method !== 'PATCH' || typeof init.body !== 'string') return forward()
    const { content, operationId } = JSON.parse(init.body)
    if (typeof content !== 'string') return forward()
    if (!operationId) throw Error('保存缺少操作编号')
    if (!operations.has(operationId)) operations.set(operationId, operations.size + 1)
    const event = { book: route, op: operations.get(operationId), size: content.length }
    const action = mode
    events.push({ ...event, type: action })
    if (action === 'offline') return error()
    if (action === 'hold') {
      if (wake) throw Error('并发重复保存')
      await new Promise(resolve => { wake = resolve })
    }
    const response = await forward()
    events.push({ ...event, type: 'reply', status: response.status })
    if (action === 'lost' && response.ok) {
      // 真实服务已保存，仅丢失回执。下一次保存必须重放同一操作编号。
      await response.text()
      return error()
    }
    return response
  }
}
module.exports = { seed, installDraftProbe }
