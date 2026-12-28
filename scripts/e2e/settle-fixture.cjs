// D184 人工构造的测试书和回环模型。仅保留类别和是否包含约定片段，不记录请求正文与请求头。
const { createServer } = require('node:http')
const { once } = require('node:events')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { join } = require('node:path')

const model = 'd184-loopback'
const other = '阿泽把一封没有邮票的信投入河边的木箱。'
const original = '黄昏时，苏青在渡口收到了半把铁钥匙。铜铃只响了三声，老渡船便离开了岸边。'
const quote = '次日清晨，苏青在桥头捡到了刻着潮汐的银钥匙。'
const revised = quote + '守桥人低声说，昨夜的钟声并非从城里传来。'
const kinds = ['chapter_summary', 'timeline_event']
const payloads = {
  chapter_summary: { summary: '苏青在桥头发现银钥匙，守桥人否认钟声来自城里。' },
  timeline_event: { title: '清晨拾钥匙', timeRef: '次日清晨', content: '苏青拾得刻有潮汐的银钥匙。' }
}

async function loopback() {
  const requests = []
  const server = createServer(async (req, res) => {
    const record = { kind: 'unknown', correctScope: false, valid: false }
    requests.push(record)
    res.setHeader('Content-Type', 'application/json')
    try {
      if (req.url !== '/v1/chat/completions' || req.method !== 'POST') throw Error('unexpected endpoint')
      let raw = ''
      req.setEncoding('utf8')
      for await (const s of req) {
        raw += s
        if (raw.length > 200000) throw Error('oversized input')
      }
      const body = JSON.parse(raw)
      if (body.model !== model || body.stream) throw Error('unexpected model')
      const prompt = body.messages.map(m => m.content).join('\n')
      const matches = kinds.filter(k => prompt.includes('"kind":"' + k + '"'))
      const kind = matches.length === 1 ? matches[0] : 'unknown'
      record.kind = kind
      record.correctScope = prompt.includes(revised) && !prompt.includes(original) && !prompt.includes(other)
      if (kind === 'unknown' || !record.correctScope) throw Error('unexpected scope')
      const content = JSON.stringify([{
        kind, op: kind === 'chapter_summary' ? 'update' : 'add',
        payload: payloads[kind], evidenceQuote: quote, confidence: 0.97
      }])
      record.valid = true
      res.end(JSON.stringify({
        object: 'chat.completion', model, id: 'mock-' + requests.length, created: Math.floor(Date.now() / 1000),
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 22, completion_tokens: 15, total_tokens: 37 }
      }))
    } catch {
      res.statusCode = 400
      res.end(JSON.stringify({ error: { message: 'D184 fixture rejected unexpected request' } }))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    requests,
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    close() { server.close(); server.closeAllConnections() }
  }
}

async function seed(api, mock, data) {
  const provider = await api('/settings/providers', 'POST', {
    name: 'D184 本机模拟', baseUrl: mock.baseUrl, apiKey: 'd184-isolated-fixture', isCustom: true
  })
  await api('/settings/model-routes/extraction', 'PUT', { providerId: provider.id, model, fallback: [] })
  const route = (await api('/settings/model-routes')).routes.find(r => r.taskType === 'extraction')
  assert.equal(route?.providerId, provider.id)
  assert.equal(route?.model, model)
  assert.deepEqual(route?.fallback, [])
  const id = (await api('/novels', 'POST', { title: '消失的潮声', inspiration: '一把能打开潮汐之门的旧钥匙。' })).id
  const path = '/novels/' + id
  await api(path + '/settle/settings', 'PUT', { autoSettle: false })
  const volumeId = (await api(path + '/volumes', 'POST', { title: '第一卷 过河' })).id
  const add = async (title, content) => {
    const { id } = await api(path + '/chapters', 'POST', { title, volumeId })
    await api(path + '/chapters/' + id, 'PATCH', { status: 'written', content, expectedContent: '', operationId: 'seed-' + id })
    return id
  }
  const controlId = await add('第一章 木箱', other)
  const chapterId = await add('第二章 潮声', original)
  const read = async id => (await api(path + '/chapters/' + id)).chapter
  const runs = async () => (await api(path + '/settle/runs')).runs
  const candidates = async (runId) => (await api(path + '/settle/candidates?runId=' + runId)).candidates
  const revise = () => api(path + '/chapters/' + chapterId, 'PATCH', { content: revised, expectedContent: original, operationId: 'revise-' + chapterId })
  const editSummary = summary => api(path + '/chapters/' + chapterId, 'PATCH', { summary })
  // 场景模拟接口会压缩时间线，故直接只读核对本轮独立测试库中的目标、标题、时间和内容。
  const timeline = () => {
    const db = new DatabaseSync(join(data, 'ai-novel-studio.db'), { readOnly: true, timeout: 5000 })
    try {
      return db.prepare('SELECT id, chapter_id AS chapterId, title, time_ref AS timeRef, content FROM timeline_event WHERE novel_id = ? ORDER BY id')
        .all(id).map(row => ({ ...row }))
    } finally {
      db.close()
    }
  }
  assert.equal((await read(chapterId)).content, original)
  assert.equal((await read(controlId)).content, other)
  assert.deepEqual(await runs(), [])
  assert.equal(mock.requests.length, 0)
  return { id, chapterId, controlId, read, runs, candidates, revise, editSummary, timeline }
}

module.exports = { loopback, seed, other, original, revised, quote, kinds, payloads }
