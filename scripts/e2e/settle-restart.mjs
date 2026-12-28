// node scripts/e2e/settle-restart.mjs（Node 24）。只用临时 SQLite、合成三章和进程内模拟模型。
// 在第二章的两种请求处分别真正终止一次子进程，再让新进程走应用启动时的 resumeSettleRuns。
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { existsSync, mkdtempSync, rmdirSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(import.meta.url)
const chapters = ['黄昏时，苏青走上渡船。', '清晨时，阿泽拾起银钥匙。', '深夜里，守桥人放下铜铃。']
const kinds = ['chapter_summary', 'timeline_event']
const stem = 'd184-restart-'
const database = 'fixture.db'

// 只处理项目服务端的无后缀相对路径。在解析时替换模型入口，子进程不加载供应商。
function installMock() {
  const src = new URL('../../server/src/', import.meta.url).href
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('.') && context.parentURL?.startsWith(src)) {
        const url = new URL(specifier, context.parentURL)
        if (url.href.replace(/\.ts$/, '') === src + 'services/jsonSafe') {
          return { shortCircuit: true, url: 'data:text/javascript,export const callLlmJson=(...a)=>globalThis.simulatedModel(...a)' }
        }
        if (!extname(specifier)) {
          for (const suffix of ['.ts', '/index.ts']) {
            if (existsSync(new URL(url.href + suffix))) return next(url.href + suffix, context)
          }
        }
      }
      return next(specifier, context)
    }
  })
}

async function worker({ dir, stopAt, restarting }) {
  assert.ok(kinds.includes(stopAt))
  assert.equal(dirname(dir), resolve(tmpdir()))
  assert.ok(basename(dir).startsWith(stem))
  const file = join(dir, database)
  assert.equal(existsSync(file), restarting)
  installMock()
  const { applyMigrations } = await import('../../server/src/db/migrate.ts')
  const { seedIfEmpty } = await import('../../server/src/db/seed.ts')
  const { createSettleRun, getSettleRun, listCandidates, processSettleRunLlm, resumeSettleRuns } =
    await import('../../server/src/services/settle/settleRunner.ts')
  const db = new DatabaseSync(file, { timeout: 5000, enableForeignKeyConstraints: true })
  try {
    db.exec('PRAGMA journal_mode=WAL')
    let novelId, runId
    if (!restarting) {
      applyMigrations(db)
      seedIfEmpty(db)
      novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('中断恢复测试')").run().lastInsertRowid)
      const add = db.prepare("INSERT INTO chapter (novel_id, title, content, status, stage) VALUES (?, ?, ?, 'written', 'drafted')")
      chapters.forEach((content, i) => add.run(novelId, '第' + (i + 1) + '章', content))
      runId = createSettleRun(db, novelId, { llm: true, llmKinds: kinds }, false).id
    } else {
      const [row] = db.prepare('SELECT id, novel_id FROM settle_run').all()
      runId = row.id
      novelId = row.novel_id
    }
    const read = () => getSettleRun(db, novelId, runId)
    const ids = read().scope.chapterIds
    assert.equal(ids.length, chapters.length)
    const candidates = () => listCandidates(db, novelId, { runId })
    globalThis.simulatedModel = async (connection, task, input, parse, label) => {
      assert.equal(connection, db)
      assert.equal(task, 'extraction')
      const { chapterId, kind } = read().progress.current
      const index = ids.indexOf(chapterId)
      const quote = chapters[index]
      assert.equal(label, 'settle-' + kind.replaceAll('_', '-'))
      assert.ok(input.messages[0].content.includes(quote))
      const stop = !restarting && index === 1 && kind === stopAt
      process.send({ type: 'request', chapter: index + 1, kind, stop })
      if (stop) return new Promise(() => {}) // 父进程收到消息后直接终止，绝不返回候选。
      const summary = kind === 'chapter_summary'
      const payload = summary ? { summary: '模拟摘要' + (index + 1) } : { title: '模拟事件', content: quote, timeRef: quote.slice(0, 2) }
      return parse([{ kind, op: summary ? 'update' : 'add', payload, evidenceQuote: quote, confidence: 0.97 }])
    }
    if (!restarting) {
      await processSettleRunLlm(db, runId)
      throw Error('首个进程未在预定模型请求处中断')
    }
    // 从新进程读回实际落盘状态。第一章完整，第二章仅保留中断前已经完成的类别。
    const before = read()
    const saved = candidates()
    assert.equal(before.status, 'running')
    assert.deepEqual(before.progress.completed, [ids[0]])
    assert.deepEqual(before.progress.current, { chapterId: ids[1], kind: stopAt })
    assert.deepEqual(before.progress.finishedKinds[ids[0]], kinds)
    assert.deepEqual(before.progress.finishedKinds[ids[1]], kinds.slice(0, kinds.indexOf(stopAt)))
    assert.equal(resumeSettleRuns(db), 1)
    for (let i = 0; i < 500 && ['queued', 'running'].includes(read().status); i++) await delay(20)
    const run = read()
    assert.equal(run.status, 'done')
    assert.equal(resumeSettleRuns(db), 0)
    const rows = candidates()
    for (const original of saved) assert.deepEqual(rows.find(c => c.id === original.id), original)
    const texts = db.prepare('SELECT content, summary FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    assert.deepEqual(texts.map(r => r.content), chapters)
    assert.ok(texts.every(r => !r.summary))
    assert.ok(rows.every(c => c.status === 'pending' && c.evidenceQuote && chapters[ids.indexOf(c.chapterId)]?.includes(c.evidenceQuote)))
    process.send({
      type: 'result', run,
      origins: rows.filter(c => kinds.includes(c.kind)).map(c => [ids.indexOf(c.chapterId) + 1, c.kind, c.result.origin]),
      count: rows.length
    })
  } finally {
    db.close()
  }
}

function launch(dir, stopAt, restarting) {
  return new Promise((resolveRun, reject) => {
    const env = { TEMP: tmpdir(), TMP: tmpdir(), TMPDIR: tmpdir(), HOME: dir, USERPROFILE: dir, LOCALAPPDATA: dir, APPDATA: dir }
    if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot
    const child = fork(script, ['--worker'], {
      cwd: dir, env, execArgv: ['--experimental-strip-types'], windowsHide: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc']
    })
    const requests = []
    let result, killed = false, failure
    const timeout = setTimeout(() => {
      failure = Error('隔离子进程超时')
      child.kill('SIGKILL')
    }, 30000)
    child.on('error', error => { failure = error })
    child.on('message', message => {
      if (message.type === 'result') result = message
      if (message.type !== 'request') return
      requests.push([message.chapter, message.kind])
      if (!restarting && message.stop) killed = child.kill('SIGKILL')
    })
    child.once('close', (code, signal) => {
      clearTimeout(timeout)
      if (failure) return reject(failure)
      if (restarting ? code !== 0 || !result : !killed || (!signal && !code)) {
        return reject(Error('子进程未按预期退出，code=' + code + ' signal=' + signal))
      }
      resolveRun({ requests, result })
    })
    child.send({ dir, stopAt, restarting })
  })
}

async function verify(stopAt) {
  const dir = mkdtempSync(join(resolve(tmpdir()), stem))
  try {
    const first = await launch(dir, stopAt, false)
    const second = await launch(dir, stopAt, true)
    const expected = chapters.flatMap((_, i) => kinds.map(kind => [i + 1, kind]))
    const cut = kinds.length + kinds.indexOf(stopAt) + 1
    assert.deepEqual(first.requests, expected.slice(0, cut))
    assert.deepEqual(second.requests, expected.slice(cut), '已完成或中断的请求被重复发送，或未继续处理余下任务')
    const { run, origins, count } = second.result
    const ids = run.scope.chapterIds
    assert.equal(run.done, chapters.length)
    assert.equal(run.total, chapters.length)
    assert.deepEqual(run.progress.completed, ids)
    assert.deepEqual(run.progress.failed, [])
    assert.deepEqual(run.progress.invalid, [])
    assert.equal(run.progress.current, undefined)
    assert.deepEqual(run.progress.degraded, [{ chapterId: ids[1], kind: stopAt, reason: 'interrupted' }])
    assert.deepEqual(run.progress.llm, { used: expected.length - 1, degraded: 1 })
    assert.equal(run.progress.duplicates, 0)
    assert.equal(run.progress.created, count)
    for (const chapterId of ids) assert.deepEqual(run.progress.finishedKinds[chapterId], kinds)
    assert.deepEqual(origins, expected.map(([chapter, kind]) => [chapter, kind, chapter === 2 && kind === stopAt ? 'local' : 'ai']))
    console.log(JSON.stringify({ ok: true, stopAt, beforeKill: first.requests, resumed: second.requests, done: run.done, origins }))
  } finally {
    assert.equal(dirname(dir), resolve(tmpdir()))
    assert.ok(basename(dir).startsWith(stem))
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(join(dir, database + suffix), { force: true })
    rmdirSync(dir)
  }
}

if (process.argv[2] === '--worker') {
  assert.ok(process.send && process.connected, '仅供本脚本的临时子进程使用')
  const onDisconnect = () => process.exit(1)
  process.once('disconnect', onDisconnect)
  const config = await new Promise(receive => process.once('message', receive))
  try {
    await worker(config)
  } finally {
    process.off('disconnect', onDisconnect)
    process.disconnect()
  }
} else {
  for (const kind of kinds) await verify(kind)
}
