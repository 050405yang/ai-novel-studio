// 长篇能力量化评估：800 章 × 约 2000 字 / 章的合成书，测检索 / 上下文组装 / 质检 / 导出耗时。
// 用法：node scripts/scale-bench.mjs [--chapters=800] [--chars=2100] [--json=out.json]
// 说明：数据全部落在内存 SQLite（与线上同 schema、同查询/分析函数），不调用任何模型，不读写用户数据。
import { createJiti } from 'jiti'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { writeFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'
import express from 'express'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = createJiti(import.meta.url)
const load = (p) => jiti.import(resolve(ROOT, p))

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = /^--([^=]+)=(.*)$/.exec(a)
    return m ? [m[1], m[2]] : [a.replace(/^--/, ''), '1']
  })
)
const N = Math.max(1, Number(args.chapters) || 800)
const TARGET_CHARS = Math.max(500, Number(args.chars) || 2100)

const { applyMigrations } = await load('server/src/db/migrate.ts')
const { seedIfEmpty } = await load('server/src/db/seed.ts')
const { buildChapterWriteContext } = await load('server/src/services/context/dynamic.ts')
const { analyzeNovelQuality } = await load('server/src/services/consistency/novelQuality.ts')
const { listConsistencyIssues } = await load('server/src/services/consistency/issues.ts')
const { crossChapterDuplicates } = await load('server/src/services/consistency/quality/textSim.ts')
const { checkQuality } = await load('server/src/services/consistency/quality/engine.ts')
const { analyzeNovelTimeline } = await load('server/src/services/consistency/novelTimeline.ts')
const { analyzeNovelLore } = await load('server/src/services/consistency/novelLore.ts')
const { analyzeNovelRelation } = await load('server/src/services/consistency/novelRelation.ts')
const { analyzeNovelForeshadow } = await load('server/src/services/consistency/novelForeshadow.ts')
const { analyzeNovelDialogue } = await load('server/src/services/consistency/novelDialogue.ts')
const { analyzeNovelArc } = await load('server/src/services/consistency/novelArc.ts')
const { analyzeNovelStyle } = await load('server/src/services/consistency/novelStyle.ts')
const { analyzeNovelDeslop } = await load('server/src/services/consistency/novelDeslop.ts')
const { createExportRouter } = await load('server/src/routes/export.ts')
const { createVolumesRouter } = await load('server/src/routes/volumes.ts')
const { registerChapterSearchRoutes } = await load('server/src/routes/chapters/search.ts')
const { createConsistencyRouter } = await load('server/src/routes/consistency.ts')
const { apiErrorMiddleware } = await load('server/src/services/apiError.ts')
const { Router } = await import('express')

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const pool = {
  names: ['林昭', '苏晚', '沈砚', '顾清', '陆沉', '白芷', '韩烈', '叶知秋', '江雪', '秦川'],
  places: ['青石长街', '寒潭渡口', '旧观星台', '北境关隘', '落霞谷', '沧浪江畔', '百草药庐', '演武场', '藏书阁', '城西密林'],
  things: ['青铜罗盘', '半卷残图', '玄铁令牌', '药王鼎', '断弦古琴', '星纹玉佩', '旧竹简', '青瓷茶盏', '朱砂符纸', '黑鞘长刀'],
  verbs: ['抬眼打量', '伸手按住', '侧身避开', '低声询问', '抬手示意', '缓缓收起', '仔细辨认', '轻轻放下', '转身望来', '皱眉沉思'],
  adj: ['潮湿的', '陈旧的', '陌生的', '冰凉的', '细碎的', '朦胧的', '凌乱的', '沉重的', '黯淡的', '温热的'],
  weather: ['夜雨敲打着屋檐', '晨雾漫过石阶', '风从山谷吹来', '残阳落在河面', '雪粒扑上窗棂', '云层压得很低', '月色照见院墙', '炉火噼啪作响', '蝉声忽远忽近', '灯笼在风里摇晃'],
}
const hanLen = (s) => (s.match(/[\u4e00-\u9fff]/g) ?? []).length

function makeChapterText(n) {
  const rand = mulberry32(0x9e3779b9 ^ (n * 2654435761))
  const pick = (arr) => arr[Math.floor(rand() * arr.length)]
  const paras = []
  let han = 0
  let guard = 0
  while (han < TARGET_CHARS && guard < 200) {
    guard++
    const sents = []
    const k = 2 + Math.floor(rand() * 2)
    for (let j = 0; j < k; j++) {
      const who = pick(pool.names)
      const who2 = pick(pool.names)
      const place = pick(pool.places)
      const thing = pick(pool.things)
      const verb = pick(pool.verbs)
      const adj = pick(pool.adj)
      const weather = pick(pool.weather)
      const tpl = Math.floor(rand() * 6)
      let s
      if (tpl === 0) s = `${weather}，${who}在${place}${verb}那件${adj}${thing}，心里盘算着接下来的去路。`
      else if (tpl === 1) s = `${who}把${thing}递到${who2}面前，声音压得很低：「你看这里，是不是和昨夜不一样了？」`
      else if (tpl === 2) s = `${who2}没有立刻回答，只是望着${place}尽头的灯火，半晌才道：「先别急着下结论。」`
      else if (tpl === 3) s = `一阵风掠过${place}，${adj}${thing}在石台上轻轻一响，${who}的目光随之落了过去。`
      else if (tpl === 4) s = `${who}沿着${place}慢慢走了几步，脚下的水声清晰起来，${who2}跟在后面没有作声。`
      else s = `${weather}，远处传来更夫的梆子声，${who}数了数时辰，知道今夜已经不能再拖了。`
      if (n === 600 && j === 0 && sents.length === 0) s = `林昭在旧观星台的暗格里发现了玄霜剑的剑鞘，鞘上刻着细密的星纹，触手冰凉。`
      sents.push(s)
    }
    let p = sents.join('')
    // 偶尔加点对话差异，避免全书段落完全同形
    if (n % 9 === 0) p += `「${pick(pool.names)}，你听。」${pick(pool.names)}说完便噤了声。`
    paras.push(p)
    han = paras.reduce((a, b) => a + hanLen(b), 0)
  }
  return paras.join('\n\n')
}

function bench(fn, times = 1) {
  const list = []
  for (let i = 0; i < times; i++) {
    const t0 = performance.now()
    const out = fn(i)
    list.push(performance.now() - t0)
    void out
  }
  list.sort((a, b) => a - b)
  return { ms: list[Math.floor(list.length / 2)], min: list[0], max: list[list.length - 1], times }
}
const r1 = (x) => Math.round(x * 10) / 10
const r2 = (x) => Math.round(x * 100) / 100

// ---------------- 建库 ----------------
const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
applyMigrations(db)
seedIfEmpty(db)

const novelId = Number(
  db
    .prepare('INSERT INTO novel (inspiration, title, framing_json) VALUES (?, ?, ?)')
    .run('长篇能力评估：王朝崩塌前的十年', '青冥长歌', JSON.stringify({ genre: '玄幻', summary: '少年自边城起势，卷入王朝与宗门之争' })).lastInsertRowid
)
db.prepare('INSERT INTO world (novel_id, manual_json, factions_json, map_json, timeline_json) VALUES (?, ?, ?, ?, ?)').run(
  novelId,
  JSON.stringify({
    力量体系: '修行分炼气、筑基、金丹、元婴、化神五境，每境三段；越境挑战极难但并非不可能。',
    地理: '北境关隘、沧浪江、落霞谷、旧观星台、青石长街构成主要活动区域，各城之间快马需数日。',
    规则: '玄霜剑为上古遗物，剑鞘刻星纹；星纹玉佩可开启观星台暗格，但每甲子只能开启一次。',
    历史: '三百年前王朝初立，镇北军驻守关隘，旧宗门退入落霞谷。'
  }),
  JSON.stringify([
    { name: '镇北军', desc: '驻守北境关隘的边军，主将韩烈，与朝廷关系微妙。' },
    { name: '观星阁', desc: '研究星象与古剑的宗门，阁主沈砚，藏书阁藏有残图。' },
    { name: '药王谷', desc: '擅医药与毒术，白芷出身于此，与百草药庐往来密切。' }
  ]),
  JSON.stringify({ 北境关隘: '城西密林', 沧浪江: '寒潭渡口', 落霞谷: '旧观星台' }),
  JSON.stringify([{ time: '王朝三百一十年春', event: '边城初雪，玄霜剑异动' }])
)
const insertChar = db.prepare("INSERT INTO character (novel_id, name, profile_json, status, ledger_json) VALUES (?, ?, ?, 'roster', ?)")
const chars = [
  ['林昭', '边城少年，父亲早亡，说话直接，重承诺，悟性高但不擅掩饰'],
  ['苏晚', '药庐学徒，心思细密，习惯用玩笑藏起担忧，怕被人看轻'],
  ['沈砚', '观星阁主，城府深，常说半句话，对旧事闭口不谈'],
  ['顾清', '镇北军副将，寡言，服从命令但有自己的判断'],
  ['陆沉', '游方剑客，亦正亦邪，喜欢试探旁人的底线'],
  ['白芷', '药王谷嫡传，语气温和，遇事先退半步再进'],
  ['韩烈', '镇北军主将，脾气烈，护短，轻视文官'],
  ['叶知秋', '朝廷使臣，说话滴水不漏，善于周旋']
]
chars.forEach(([name, gap], i) => {
  insertChar.run(
    novelId, name,
    JSON.stringify({ identity: gap, personality: gap, goal: '查清旧观星台异动', weakness: '不愿连累同伴', speech: gap }),
    JSON.stringify({ states: [`第${i + 1}章后在青石长街停留`, '持有信物'] })
  )
})

const VOLS = 8
const volIds = []
for (let v = 0; v < VOLS; v++) {
  const id = Number(
    db
      .prepare('INSERT INTO volume (novel_id, title, strategy_json, order_index) VALUES (?, ?, ?, ?)')
      .run(novelId, `第${v + 1}卷`, JSON.stringify({ theme: `卷${v + 1}主题：追寻与抉择`, coreConflict: '边军与朝廷的猜忌', payoff: '揭开旧观星台一角' }), v)
      .lastInsertRowid
  )
  volIds.push(id)
}

const insertCh = db.prepare(
  "INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status, word_count) VALUES (?, ?, ?, ?, ?, ?, 'written', ?)"
)
const chapterIds = []
const tSeed0 = performance.now()
db.exec('BEGIN')
for (let i = 1; i <= N; i++) {
  const v = Math.min(VOLS - 1, Math.floor((i - 1) / Math.ceil(N / VOLS)))
  const content = makeChapterText(i)
  const title = `第${i}章 ${['雪夜来客', '旧台星图', '渡口风声', '剑鞘初现', '药庐灯火', '关前对峙', '暗格秘辛', '残图所指'][i % 8]}`
  const summary = `第${i}章：${pool.names[i % pool.names.length]}在${pool.places[i % pool.places.length]}追查线索，与${pool.names[(i + 3) % pool.names.length]}交换了情报，决定下一步前往${pool.places[(i + 2) % pool.places.length]}。`
  const goal = JSON.stringify({ title: title.slice(title.indexOf(' ') + 1), goal: `推进第${i}段剧情：主角查探旧观星台线索`, scenes: [{ title: '开场', summary: '路遇异样' }, { title: '交锋', summary: '与对手试探' }, { title: '收束', summary: '留下钩子' }] })
  const id = Number(insertCh.run(novelId, volIds[v], title, summary, goal, content, hanLen(content)).lastInsertRowid)
  chapterIds.push(id)
}
db.exec('COMMIT')
const seedMs = performance.now() - tSeed0

// 伏笔 / 事实 / 时间线事件
const insertF = db.prepare('INSERT INTO foreshadow (novel_id, chapter_id, content, status) VALUES (?, ?, ?, ?)')
for (let i = 0; i < 40; i++) {
  insertF.run(novelId, chapterIds[Math.min(N - 1, i * 15)], `第${i + 1}条伏笔：${pool.things[i % pool.things.length]}的来历与旧观星台暗格相关`, i % 3 === 0 ? 'paid' : 'laid')
}
const insertFact = db.prepare('INSERT INTO fact (novel_id, chapter_id, content, confirmed) VALUES (?, ?, ?, ?)')
for (let i = 0; i < 60; i++) {
  insertFact.run(novelId, chapterIds[Math.min(N - 1, i * 10)], `已确认事实${i + 1}：${pool.names[i % pool.names.length]}于第${i * 10 + 1}章抵达${pool.places[i % pool.places.length]}`, 1)
}
const insertEv = db.prepare('INSERT INTO timeline_event (novel_id, chapter_id, title, content, time_ref) VALUES (?, ?, ?, ?, ?)')
for (let i = 0; i < 40; i++) {
  insertEv.run(novelId, chapterIds[Math.min(N - 1, i * 15)], `事件${i + 1}`, `${pool.names[i % pool.names.length]}在${pool.places[i % pool.places.length]}取得线索`, `第${i * 15 + 1}章`)
}
// 知识库 12 篇（含 1 篇直塞）
const insertKb = db.prepare("INSERT INTO kb_doc (novel_id, title, source, content, status) VALUES (?, ?, '评估', ?, ?)")
for (let i = 0; i < 12; i++) {
  const body = `设定资料第${i + 1}篇：太虚诀第${i + 1}层心法要求以星纹玉佩为引，于旧观星台静坐三日；此诀与玄霜剑相合，可镇北境寒毒。` + `补充说明：${pool.places[i % pool.places.length]}一带灵气稀薄，修行需借药王鼎熬制药汤。`.repeat(6)
  insertKb.run(novelId, `设定资料${i + 1}`, body, i === 0 ? 'direct' : 'ready')
}
// 词料 / 热点
const insertLex = db.prepare("INSERT INTO lexicon_entry (id, text, kind, tags_json, note, source) VALUES (?, ?, 'word', ?, '', '评估')")
for (let i = 0; i < 120; i++) {
  const name = pool.names[i % pool.names.length]
  insertLex.run(`lex-${i}`, i % 20 === 0 ? `旧观星台${pool.things[i % pool.things.length]}` : `${pool.places[i % pool.places.length]}${i % 7 === 0 ? '线索' : '风声'}`, JSON.stringify([name, pool.places[i % pool.places.length], `标签${i % 10}`]))
}
const insertHot = db.prepare("INSERT INTO hotspot_card (id, title, source, date, category, url, tags_json, note) VALUES (?, ?, '评估', '2026-12-22', 'other', '', ?, '')")
for (let i = 0; i < 60; i++) {
  insertHot.run(`hot-${i}`, `热点${i}：${i % 5 === 0 ? '古风剑修' : '长篇连载'}话题`, JSON.stringify([pool.names[i % pool.names.length], '连载']))
}

// 计划章（第 N+1 章，空正文，用于上下文组装）
const plannedId = Number(
  db.prepare("INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status, word_count) VALUES (?, ?, ?, ?, ?, '', 'planned', 0)")
    .run(novelId, volIds[VOLS - 1], `第${N + 1}章 暗流初动`, '主角与同伴在旧观星台核对线索，察觉有人尾随，决定分头行动。', JSON.stringify({ title: '暗流初动', goal: '主角与苏晚在旧观星台对话，试探彼此掌握的信息，结尾留下尾随者线索', scenes: [{ title: '登台', summary: '发现暗格被打开过' }, { title: '对话', summary: '两人互相试探' }, { title: '尾随', summary: '听见脚步声' }] }))
    .lastInsertRowid
)

const totalChars = db.prepare("SELECT SUM(LENGTH(content)) AS c, SUM(word_count) AS w, COUNT(*) AS n FROM chapter WHERE novel_id = ? AND content != ''").get(novelId)
const dbBytes = db.prepare('PRAGMA page_count').get().page_count * db.prepare('PRAGMA page_size').get().page_size

console.log(`[scale-bench] 合成书：${N} 章 × 约 ${TARGET_CHARS} 字（汉字 ${Number(totalChars.w).toLocaleString()}，字符 ${Number(totalChars.c).toLocaleString()}），内存库 ${(dbBytes / 1048576).toFixed(1)}MB；建库 ${r1(seedMs)}ms`)

if (args.only === 'dup') {
  const chapters = db.prepare("SELECT id, title, content FROM chapter WHERE novel_id = ? AND content != '' ORDER BY id").all(novelId).map((r) => ({ text: r.content }))
  const t0 = performance.now()
  const out = crossChapterDuplicates(chapters, { threshold: 0.4, limit: 40 })
  console.log(`[only=dup] ${r1(performance.now() - t0)}ms indexed=${out.indexed} total=${out.total}`)
  db.close()
  process.exit(0)
}

const report = { generatedAt: new Date().toISOString(), chapters: N, targetChars: TARGET_CHARS, totalHan: Number(totalChars.w), dbMB: r2(dbBytes / 1048576), seedMs: r1(seedMs), results: {} }

// ---------------- HTTP 挂载（只用路由，不启调度器） ----------------
const app = express()
app.use(express.json({ limit: '10mb' }))
app.use('/api/novels', createExportRouter(db))
app.use('/api/novels', createVolumesRouter(db))
const chapterRouter = Router()
registerChapterSearchRoutes(chapterRouter, db)
app.use('/api/novels', chapterRouter)
app.use('/api/novels', createConsistencyRouter(db))
app.use(apiErrorMiddleware)
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
const port = server.address().port
const base = `http://127.0.0.1:${port}`
async function httpBench(path, times = 3) {
  const list = []
  let last = null
  for (let i = 0; i < times; i++) {
    const t0 = performance.now()
    try {
      const res = await fetch(base + path, { headers: { connection: 'close' } })
      const buf = Buffer.from(await res.arrayBuffer())
      list.push(performance.now() - t0)
      last = { status: res.status, bytes: buf.length, body: buf }
    } catch (err) {
      list.push(performance.now() - t0)
      last = { status: 0, bytes: 0, body: Buffer.alloc(0), error: err instanceof Error ? err.message : String(err) }
    }
  }
  list.sort((a, b) => a - b)
  return {
    ms: r1(list[Math.floor(list.length / 2)]), min: r1(list[0]), max: r1(list[list.length - 1]),
    status: last.status, bytes: last.bytes, body: last.body, error: last.error
  }
}

// 1) 检索（书内全文检索：LIKE 扫全表）
const searchQueries = ['林昭', '玄霜剑', '太虚诀', '量子纠缠']
report.results.search = []
for (const q of searchQueries) {
  const r = await httpBench(`/api/novels/${novelId}/search?q=${encodeURIComponent(q)}`, 5)
  let count = null
  try { const j = JSON.parse(r.body.toString('utf8')); count = { chapters: j.chapters?.length ?? 0, kb: j.kb?.length ?? 0 } } catch {}
  report.results.search.push({ query: q, ms: r.ms, min: r.min, max: r.max, status: r.status, hits: count })
  console.log(`[检索] q=${q} ${r.ms}ms (min ${r.min}/max ${r.max}) hits=${JSON.stringify(count)}`)
}
// 章节列表（800 章规模）
{
  const r = await httpBench(`/api/novels/${novelId}/chapters`, 3)
  report.results.chapterList = { ms: r.ms, status: r.status, bytes: r.bytes }
  console.log(`[章节列表] ${r.ms}ms status=${r.status} bytes=${r.bytes}`)
}

// 2) 上下文组装（第 N+1 章，空正文：真实生成场景）
const ctx = buildChapterWriteContext(db, novelId, plannedId)
report.results.context = {
  ms: r1(bench(() => buildChapterWriteContext(db, novelId, plannedId), 5).ms),
  detail: bench(() => buildChapterWriteContext(db, novelId, plannedId), 5),
  budgetUsed: ctx.budgetUsed, budgetLimit: ctx.budgetLimit, chars: (ctx.messages[0].content ?? '').length, frozenHash: ctx.frozenHash
}
console.log(`[上下文组装] 第 ${N + 1} 章 ${report.results.context.ms}ms（${report.results.context.detail.min}/${report.results.context.detail.max}）tokens=${ctx.budgetUsed}/${ctx.budgetLimit} chars=${report.results.context.chars}`)
// 上下文预览（GET）
{
  const r = await httpBench(`/api/novels/${novelId}/chapters/${plannedId}/context-preview`, 3)
  report.results.contextPreview = { ms: r.ms, status: r.status, bytes: r.bytes }
  console.log(`[上下文预览] ${r.ms}ms status=${r.status}`)
}
// 连续组装 20 章（模拟批量生产时的确定性组装成本，不含模型）
{
  const t0 = performance.now()
  const ids = []
  db.exec('BEGIN')
  for (let i = 0; i < 20; i++) {
    ids.push(Number(db.prepare("INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status, word_count) VALUES (?, ?, ?, ?, ?, '', 'planned', 0)").run(novelId, volIds[VOLS - 1], `批测章${i}`, `批测摘要${i}：主角在旧观星台查探线索。`, JSON.stringify({ goal: `批测目标${i}：对话与试探` })).lastInsertRowid))
    buildChapterWriteContext(db, novelId, ids[i])
  }
  db.exec('ROLLBACK')
  const ms = performance.now() - t0
  report.results.contextBatch = { msPerChapter: r2(ms / 20), totalMs: r1(ms), chapters: 20 }
  console.log(`[批量上下文组装] 20 章 ${r1(ms)}ms → ${r2(ms / 20)}ms/章（无缓存复用）`)
}

// 3) 质检 / 一致性
const qualityTimer = bench(() => analyzeNovelQuality(db, novelId), 1)
const qualityRes = analyzeNovelQuality(db, novelId)
report.results.quality = { ms: r1(qualityTimer.ms), checkedChapters: qualityRes.checkedChapters, avgNoAiScore: qualityRes.avgNoAiScore }
console.log(`[质检 full] analyzeNovelQuality ${r1(qualityTimer.ms)}ms chapters=${qualityRes.checkedChapters} avgNoAi=${qualityRes.avgNoAiScore}`)

const issuesTimer = bench(() => listConsistencyIssues(db, novelId), 1)
const issuesRes = listConsistencyIssues(db, novelId)
report.results.issues = { ms: r1(issuesTimer.ms), min: r1(issuesTimer.min), max: r1(issuesTimer.max), total: issuesRes.total, byLevel: issuesRes.summary.byLevel, bySource: issuesRes.summary.bySource }
console.log(`[质检 full] listConsistencyIssues ${r1(issuesTimer.ms)}ms（${r1(issuesTimer.min)}/${r1(issuesTimer.max)}）total=${issuesRes.total} bySource=${JSON.stringify(issuesRes.summary.bySource)}`)
{
  const r = await httpBench(`/api/novels/${novelId}/consistency/issues`, 1)
  report.results.issuesApi = { ms: r.ms, status: r.status, bytes: r.bytes, error: r.error }
  console.log(`[问题清单 API] ${r.ms}ms status=${r.status} bytes=${r.bytes}${r.error ? ` error=${r.error}` : ''}`)
}
{
  const r = await httpBench(`/api/novels/${novelId}/consistency/quality`, 1)
  report.results.qualityApi = { ms: r.ms, status: r.status, bytes: r.bytes, error: r.error }
  console.log(`[质检 API full] ${r.ms}ms status=${r.status} bytes=${r.bytes}${r.error ? ` error=${r.error}` : ''}`)
}
// 分项分析器耗时
const analyzers = [
  ['timeline', () => analyzeNovelTimeline(db, novelId)],
  ['lore', () => analyzeNovelLore(db, novelId)],
  ['relation', () => analyzeNovelRelation(db, novelId)],
  ['foreshadow', () => analyzeNovelForeshadow(db, novelId)],
  ['dialogue', () => analyzeNovelDialogue(db, novelId)],
  ['arc', () => analyzeNovelArc(db, novelId)],
  ['style', () => analyzeNovelStyle(db, novelId)],
  ['deslop', () => analyzeNovelDeslop(db, novelId)]
]
report.results.analyzers = {}
for (const [name, fn] of analyzers) {
  const b = bench(fn, 1)
  report.results.analyzers[name] = r1(b.ms)
  console.log(`[分项] ${name} ${r1(b.ms)}ms`)
}
// 跨章重复：默认 maxSegments=1000 与不截断（20000）
{
  const chapters = db.prepare("SELECT id, title, content FROM chapter WHERE novel_id = ? AND content != '' ORDER BY id").all(novelId).map((r) => ({ text: r.content }))
  const bDefault = bench(() => crossChapterDuplicates(chapters, { threshold: 0.4, limit: 40 }), 1)
  const outDefault = crossChapterDuplicates(chapters, { threshold: 0.4, limit: 40 })
  report.results.dupDefault = { ms: r1(bDefault.ms), indexed: outDefault.indexed, total: outDefault.total, truncated: outDefault.truncated }
  console.log(`[跨章重复-默认] ${r1(bDefault.ms)}ms indexed=${outDefault.indexed} truncated=${outDefault.truncated} total=${outDefault.total}`)
  const bFull = bench(() => crossChapterDuplicates(chapters, { threshold: 0.4, limit: 40, maxSegments: 100000 }), 1)
  const outFull = crossChapterDuplicates(chapters, { threshold: 0.4, limit: 40, maxSegments: 100000 })
  report.results.dupFull = { ms: r1(bFull.ms), indexed: outFull.indexed, total: outFull.total, truncated: outFull.truncated }
  console.log(`[跨章重复-全量] ${r1(bFull.ms)}ms indexed=${outFull.indexed} truncated=${outFull.truncated} total=${outFull.total}`)
}
// 单章质检（保存后逐章检查）
{
  const oneText = db.prepare('SELECT content FROM chapter WHERE id = ?').get(chapterIds[Math.floor(N / 2)]).content
  const b = bench(() => checkQuality(oneText), 20)
  report.results.singleQuality = { ms: r2(b.ms), min: r2(b.min), max: r2(b.max), chars: oneText.length }
  console.log(`[单章质检] ${r2(b.ms)}ms/章（${r2(b.min)}/${r2(b.max)}）`)
}

// 4) 导出（txt / md / docx / epub）
report.results.export = {}
for (const format of ['txt', 'md', 'docx', 'epub']) {
  try {
    const r = await httpBench(`/api/novels/${novelId}/export?format=${format}`, 1)
    report.results.export[format] = { ms: r.ms, status: r.status, bytes: r.bytes }
    console.log(`[导出] ${format} ${r.ms}ms status=${r.status} bytes=${r.bytes}`)
  } catch (err) {
    report.results.export[format] = { error: err instanceof Error ? err.message : String(err) }
    console.log(`[导出] ${format} 失败：${err instanceof Error ? err.message : String(err)}`)
  }
}
// 导出预览
{
  const r = await httpBench(`/api/novels/${novelId}/export-preview`, 1)
  report.results.exportPreview = { ms: r.ms, status: r.status, bytes: r.bytes }
  console.log(`[导出预览] ${r.ms}ms status=${r.status} bytes=${r.bytes}`)
}

server.close()
db.close()

if (args.json) {
  writeFileSync(resolve(ROOT, args.json), JSON.stringify(report, null, 2), 'utf8')
  console.log(`[scale-bench] 结果已写入 ${args.json}`)
}
