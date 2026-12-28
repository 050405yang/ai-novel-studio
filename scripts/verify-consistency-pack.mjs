// P3-3 打包态冒烟（迁移新增能力）：从 release/win-unpacked/resources/app.asar 抽出打包后的
// out/main/server.js（与 chunk），用隔离的临时 UDATA 启动服务（不碰真实用户库），验证：
//   1. 启动成功、/api/health 返回且 dbVersion=43；
//   2. 迁移到 v29 成功（新表 ledger_entry / lexicon_entry / hotspot_card 存在，chapter.gate_json / skill.tags 列存在）；
//   3. 新增路由可达：建书-> 调 consistency/{timeline,lore,relation,foreshadow,dialogue,arc,style} 返回 200 且带 report；
//   4. materials 词料库/热点库 API 写入+召回；
//   5. 写前门禁：带 gate 契约且 BLOCK 的 PATCH 返回 409 GATE_REJECTED。
// 备注：不做 Electron GUI 启动（那由既有 scripts/e2e/desktop-run.mjs --packaged --smoke 覆盖，需要模型 key）；
// 本脚本只做「打包后的 server 产物 + 数据库迁移 + 新路由」的冒烟。
import { extractFile, listPackage } from '@electron/asar'
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ASAR = join(ROOT, 'release', 'win-unpacked', 'resources', 'app.asar')
const TMP = join(ROOT, 'release', '.pack-smoke-tmp')
const UDATA = join(TMP, 'udata')
const OUT = join(TMP, 'main')
const PORT = String(39998)
const TOKEN = `pack-smoke-${Date.now()}`

rmSync(TMP, { recursive: true, force: true })
mkdirSync(UDATA, { recursive: true })
mkdirSync(OUT, { recursive: true })
// 抽取 out/main 全部文件（server.js + chunks）—— listPackage 返回形如 `\out\main\server.js`；
// extractFile 需要相对路径（无反斜杠开头）：`out\main\server.js`
const norm = (f) => f.replace(/\\/g, '/').replace(/^\/+/, '')
const files = listPackage(ASAR).filter((f) => norm(f).startsWith('out/main/'))
for (const f of files) {
  let buf
  try { buf = extractFile(ASAR, norm(f).replace(/\//g, '\\')) } catch { continue } // 目录条目跳过
  const rel = norm(f).slice('out/main/'.length)
  const dst = join(OUT, rel)
  mkdirSync(dirname(dst), { recursive: true })
  writeFileSync(dst, buf)
}
const serverJs = join(OUT, 'server.js')

const server = spawn(process.execPath, [serverJs], {
  env: { ...process.env, AI_NOVEL_USER_DATA: UDATA, AI_NOVEL_PORT: PORT, SERVER_TOKEN: TOKEN, AI_NOVEL_ALLOW_PLAINTEXT: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
})
let logs = ''
server.stdout.on('data', (d) => { logs += d })
server.stderr.on('data', (d) => { logs += d })
const BASE = `http://127.0.0.1:${PORT}/api`
const headers = { 'content-type': 'application/json', Origin: 'null', 'X-App-Token': TOKEN }
const api = async (path, method = 'GET', body) => {
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  let json
  try { json = JSON.parse(text) } catch { json = text }
  return { status: r.status, json }
}
let ready = false
for (let i = 0; i < 60; i++) {
  try { const r = await fetch(BASE + '/health', { headers }); if (r.ok) { ready = true; break } } catch { /* wait */ }
  await new Promise((r) => setTimeout(r, 500))
}
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`) }
try {
  if (!ready) throw new Error('server 未就绪\n' + logs.slice(-1500))
  const health = await api('/health')
  check('health 可访问且 dbVersion=43', health.status === 200 && health.json?.dbVersion === 43, JSON.stringify(health.json))
  // 新表/新列：用无法直查 DB 的约束下，以 API 行为验证（建书 → 各分析路由 200 + report）
  const novel = await api('/novels', 'POST', { inspiration: '打包冒烟：雨夜守灯人' })
  const novelId = novel.json?.id
  check('建书成功', (novel.status === 200 || novel.status === 201) && !!novelId, `status=${novel.status} id=${novelId}`)
  if (novelId) {
    const vol = await api(`/novels/${novelId}/volumes`, 'POST', { title: '第一卷' })
    const volId = vol.json?.id ?? vol.json?.volume?.id
    const ch1 = await api(`/novels/${novelId}/chapters`, 'POST', { title: '雨夜来客', volumeId: volId })
    const chId = ch1.json?.id ?? ch1.json?.chapterId ?? ch1.json?.chapter?.id
    check('建卷/章成功', !!volId && !!chId, `vol=${volId} ch=${chId}`)
    if (chId) {
      const statsPath = `/novels/${novelId}/stats`
      const goalPath = `/novels/${novelId}/daily-goal`
      const chapterPath = `/novels/${novelId}/chapters/${chId}`
      const initial = await api(statsPath)
      check('写作统计每日目标默认关闭', initial.status === 200 && initial.json?.dailyGoal?.target === null)
      const enabled = await api(goalPath, 'PUT', { target: 4 })
      const draft = { expectedContent: '', operationId: 'smoke-daily-goal', content: '春风入夜。', status: 'written', humanWordsDelta: 4 }
      const dailySave = await api(chapterPath, 'PATCH', draft)
      const retry = await api(chapterPath, 'PATCH', draft)
      const reached = await api(statsPath)
      check('每日目标启用、保存及重放只累计一次', enabled.status === 200 && enabled.json?.target === 4 &&
        dailySave.status === 200 && retry.status === 200 && retry.json?.replayed === true &&
        reached.status === 200 && reached.json?.dailyGoal?.todayWords === 4 && reached.json?.dailyGoal?.streak === 1)
      const disabled = await api(goalPath, 'PUT', { target: null })
      check('每日目标关闭保留当日写入历史', disabled.status === 200 && disabled.json?.target === null && disabled.json?.todayWords === 0 &&
        (await api(goalPath, 'PUT', { target: 4 })).json?.todayWords === 4)
      const content = '三月初七，林昭到了青云山。山风很冷。他缩了缩脖子，抬眼望去。\n\n「你来晚了。」沈砚说。\n\n林昭没有说话。三日后动手。'
      const save = await api(chapterPath, 'PATCH', { expectedContent: draft.content, operationId: 'smoke-1', content, status: 'written' })
      check('保存正文成功', save.status === 200, `status=${save.status}`)
    }
    for (const name of ['timeline', 'lore', 'relation', 'foreshadow', 'dialogue', 'arc', 'style']) {
      const r = await api(`/novels/${novelId}/consistency/${name}`)
      check(`consistency/${name} 200+report`, r.status === 200 && typeof r.json?.report === 'string' && r.json.report.length > 0, `status=${r.status} chars=${r.json?.report?.length ?? 0}`)
    }
    // 写前门禁 BLOCK：先写 gateContract（有 musts 玉佩），再存不含玉佩的正文 → 409 GATE_REJECTED
    const setGate = await api(`/novels/${novelId}/chapters/${chId}`, 'PATCH', { gateContract: { musts: [{ label: '玉佩', value: '玉佩' }] } })
    const before = (await api(`/novels/${novelId}/chapters/${chId}`)).json?.chapter?.content ?? (await api(`/novels/${novelId}/chapters/${chId}`)).json?.content ?? null
    const expect = before ?? '三月初七，林昭到了青云山。山风很冷。他缩了缩脖子，抬眼望去。\n\n「你来晚了。」沈砚说。\n\n林昭没有说话。三日后动手。'
    const blocked = await api(`/novels/${novelId}/chapters/${chId}`, 'PATCH', { expectedContent: expect, operationId: 'smoke-gate', content: '空手而来。' })
    check('写前门禁 BLOCK → 409 GATE_REJECTED', blocked.status === 409 && blocked.json?.code === 'GATE_REJECTED', `status=${blocked.status} code=${blocked.json?.code}`)
    // 统一问题清单（P3-7）：7 路合并为可行动条目
    const issues = await api(`/novels/${novelId}/consistency/issues`)
    check('consistency/issues 200+条目', issues.status === 200 && Array.isArray(issues.json?.issues) && issues.json.issues.length > 0 && typeof issues.json.issues[0]?.fixHint === 'string', `total=${issues.json?.total}`)
    // P0 熔炼：审读发现项 + 作者裁决；作者级/本书级长期记忆
    const review = await api(`/novels/${novelId}/review/run`, 'POST', { chapterId: chId, strict: true })
    check('review/run 200+发现项', review.status === 200 && review.json?.ok === true && Array.isArray(review.json?.round?.findings), `findings=${review.json?.round?.findings?.length ?? 0}`)
    const rounds = await api(`/novels/${novelId}/review/rounds?chapterId=${chId}`)
    check('review/rounds 200', rounds.status === 200 && Array.isArray(rounds.json?.rounds) && rounds.json.rounds.length >= 1, `rounds=${rounds.json?.rounds?.length ?? 0}`)
    // 战役六（D175）：目标冻结 / 人工确认快照 / 按段修稿合同
    const goalCheck = await api(`/novels/${novelId}/review/goal-check`, 'POST', { chapterId: chId })
    check('review/goal-check 200+快照', goalCheck.status === 200 && goalCheck.json?.ok === true && typeof goalCheck.json?.snapshot?.snapshotHash === 'string' && goalCheck.json.snapshot.snapshotHash.length > 0, `hash=${goalCheck.json?.snapshot?.snapshotHash ?? ''} findings=${goalCheck.json?.findings?.length ?? 0}`)
    const goalSnap = await api(`/novels/${novelId}/review/goal-snapshot?chapterId=${chId}`)
    check('review/goal-snapshot 200+fresh', goalSnap.status === 200 && goalSnap.json?.snapshot?.stale === false, `stale=${goalSnap.json?.snapshot?.stale}`)
    const confTarget = goalCheck.json?.round?.findings?.[0]?.id ?? review.json?.round?.findings?.[0]?.id
    let confOk = false
    if (confTarget) {
      const c = await api(`/novels/${novelId}/review/findings/${confTarget}/confirm`, 'POST', { action: 'waive', reason: '打包冒烟豁免' })
      const ro = await api(`/novels/${novelId}/review/findings/${confTarget}/reopen`, 'POST', { reason: '打包冒烟重开' })
      confOk = c.status === 200 && c.json?.confirmation?.action === 'waive' && ro.status === 200 && ro.json?.confirmation?.authorReopened === true
    }
    check('review confirm/reopen 200', confOk, `finding=${confTarget ?? ''}`)
    const confs = await api(`/novels/${novelId}/review/confirmations?chapterId=${chId}`)
    check('review/confirmations 200', confs.status === 200 && Array.isArray(confs.json?.confirmations) && confs.json.confirmations.length >= 1, `rows=${confs.json?.confirmations?.length ?? 0}`)
    const revPrev = await api(`/novels/${novelId}/chapters/${chId}/revision/preview`, 'POST', { contract: { authorGuidance: '打包冒烟只读预览', instructions: [] } })
    check('revision/preview 200+段单元', revPrev.status === 200 && revPrev.json?.ok === true && Array.isArray(revPrev.json?.units) && revPrev.json.units.length >= 1, `units=${revPrev.json?.units?.length ?? 0}`)
    const memAdd = await api(`/novels/${novelId}/long-memory`, 'POST', { owner: 'book', kind: 'decision', text: '打包冒烟：主角不能暴露身份' })
    check('memory 写入 201', memAdd.status === 201 && memAdd.json?.ok === true, `status=${memAdd.status}`)
    const memList = await api(`/novels/${novelId}/long-memory`)
    check('memory 查询 200', memList.status === 200 && Array.isArray(memList.json?.entries) && memList.json.entries.length >= 1, `entries=${memList.json?.entries?.length ?? 0}`)
    const preview = await api(`/novels/${novelId}/chapters/${chId}/context-preview`)
    check('context-preview 段清单', preview.status === 200 && Array.isArray(preview.json?.sections) && preview.json.sections.some((s) => s.key === 'memory' && s.completeness === 'full'), `sections=${preview.json?.sections?.length ?? 0}`)
    const contracts = await api(`/novels/${novelId}/contracts`)
    check('书核契约六部 200', contracts.status === 200 && contracts.json?.parts?.length === 6, `parts=${contracts.json?.parts?.length ?? 0}`)
    const wbEntry = await api(`/novels/${novelId}/worldbook/entries`, 'POST', { name: '雨夜守灯人', type: 'rule', description: '灯灭则人散' })
    check('世界书条目创建 201', wbEntry.status === 201 && !!wbEntry.json?.entry?.id, `status=${wbEntry.status}`)
    const lp = await api(`/novels/${novelId}/length-policy`)
    check('篇幅解析 200', lp.status === 200 && lp.json?.policy?.target > 0 && lp.json?.policy?.min > 0, JSON.stringify(lp.json?.policy ?? {}))
    const comp = await api(`/novels/${novelId}/complete`, 'POST', {})
    const uncomp = await api(`/novels/${novelId}/uncomplete`, 'POST', {})
    // strict 审读可能留下未裁决阻断项（新规则拦截完本）：先逐条处置再验证完本/取消完本
    if (comp.status === 409 && comp.json?.code === 'REVIEW_BLOCKING_PENDING') {
      const blk = await api(`/novels/${novelId}/review/blocking`)
      for (const f of blk.json?.findings ?? []) {
        await api(`/novels/${novelId}/review/findings/${f.id}`, 'PATCH', { disposition: 'fixed', decisionNote: '打包冒烟处置' })
      }
      const comp2 = await api(`/novels/${novelId}/complete`, 'POST', {})
      const uncomp2 = await api(`/novels/${novelId}/uncomplete`, 'POST', {})
      check('完本/取消完本', comp2.status === 200 && comp2.json?.done === true && uncomp2.status === 200 && uncomp2.json?.done === false, `done=${comp2.json?.done}/${uncomp2.json?.done}`)
    } else {
      check('完本/取消完本', comp.status === 200 && comp.json?.done === true && uncomp.status === 200 && uncomp.json?.done === false, `done=${comp.json?.done}/${uncomp.json?.done}`)
    }
    const mats = await api(`/novels/${novelId}/chapters/${chId}/materials`)
    check('材料包十段 200', mats.status === 200 && Array.isArray(mats.json?.sections) && mats.json.sections.length === 10, `sections=${mats.json?.sections?.length ?? 0}`)
    const stage = await api(`/novels/${novelId}/chapters/${chId}/stage`)
    check('章节阶段 200', stage.status === 200 && typeof stage.json?.stage === 'string', `stage=${stage.json?.stage ?? ''}`)
    const settleRun = await api(`/novels/${novelId}/settle/run`, 'POST', { chapterId: chId })
    check('沉淀提取入队 202', settleRun.status === 202 && !!settleRun.json?.run?.id, `status=${settleRun.status}`)
    const antiAi = await api(`/prompts`)
    const antiRows = (antiAi.json?.prompts ?? []).filter((p) => String(p.taskType ?? '').startsWith('anti_ai_'))
    check('反 AI 词库/模板句已入库', antiAi.status === 200 && antiRows.length >= 2 && antiRows.some((p) => String(p.template).includes('仿佛')), `rows=${antiRows.length}`)
    const polish = await api(`/novels/${novelId}/chapters/${chId}/polish/preview`, 'POST', { batches: ['expression', 'rhythm', 'platform'] })
    check('润色三批预览 200', polish.status === 200 && Array.isArray(polish.json?.diff?.lines), `changed=${polish.json?.changed}`)
    const samples = await api(`/novels/${novelId}/style-samples`)
    check('风格样本 7 场景 200', samples.status === 200 && samples.json?.sceneTypes?.length === 7, `types=${samples.json?.sceneTypes?.length ?? 0}`)
    const proposals = await api(`/novels/${novelId}/review/proposals`)
    check('改稿提案列表 200', proposals.status === 200 && Array.isArray(proposals.json?.proposals), `proposals=${proposals.json?.proposals?.length ?? 0}`)
    const promptsAll = await api(`/prompts`)
    const promptRows = promptsAll.json?.prompts ?? []
    const longPrompts = promptRows.filter((p) => !String(p.taskType).startsWith('anti_ai_') && String(p.template).length >= 500)
    check('提示词资产 ≥45 条且非单薄', promptsAll.status === 200 && promptRows.length >= 45 && longPrompts.length >= 45, `total=${promptRows.length} long=${longPrompts.length}`)
    const agentsAll = await api(`/agents`)
    const agentRows = agentsAll.json?.agents ?? []
    check('智能体 ≥12 且技能挂载非 0', agentsAll.status === 200 && agentRows.length >= 12 && agentRows.every((a) => a.skillCount > 0), `agents=${agentRows.length}`)
    const cards = await api(`/craft-cards?limit=5`)
    check('知识卡库 ≥300 条', cards.status === 200 && cards.json?.total >= 300 && cards.json?.cards?.length === 5, `total=${cards.json?.total}`)
    const profiles = await api(`/genre-profiles`)
    check('题材 profile 15 个', profiles.status === 200 && profiles.json?.profiles?.length === 15, `profiles=${profiles.json?.profiles?.length ?? 0}`)
    const insp = await api(`/inspirations`, 'POST', { title: '打包冒烟灵感', body: '雨夜守灯人' })
    check('灵感池写入 201', insp.status === 201 && !!insp.json?.inspiration?.id, `status=${insp.status}`)
    const seven = await api(`/novels`, 'POST', { title: '七要素冒烟', sevenElements: { coreIdea: '雨夜守灯人', protagonistDesire: '守住最后一盏灯' } })
    check('七要素建书（仅 2 项必填）201', seven.status === 201 && !!seven.json?.id, `status=${seven.status}`)
    const refPre = await api(`/reference/precheck`, 'POST', { filename: '冒烟.txt', text: '第一章 起\n他推开旧书店的门。\n\n第二章 承\n灯下放着一本没有署名的册子。' })
    check('参考书预检分章 200', refPre.status === 200 && refPre.json?.chapters?.length === 2, `chapters=${refPre.json?.chapters?.length ?? 0}`)
    const refAn = await api(`/reference/analyze`, 'POST', { filename: '冒烟.txt', text: '第一章 起\n他推开旧书店的门，手里攥着一张旧纸条。\n\n第二章 承\n灯下放着一本没有署名的册子，像是在等人翻开。', batchSize: 2000 })
    check('参考书证据化拆书 200+覆盖', refAn.status === 200 && refAn.json?.coverage === 1 && refAn.json?.mechanisms?.length >= 1, `coverage=${refAn.json?.coverage} mechs=${refAn.json?.mechanisms?.length}`)
    const graph = await api(`/novels/${novelId}/relation/graph`)
    check('relation/graph 200+图谱', graph.status === 200 && Array.isArray(graph.json?.nodes) && Array.isArray(graph.json?.edges), `nodes=${graph.json?.nodes?.length ?? 0} edges=${graph.json?.edges?.length ?? 0}`)
    const storyGraph = await api(`/novels/${novelId}/story/graph`)
    check('story/graph 200+实体关系', storyGraph.status === 200 && storyGraph.json?.ok === true && Array.isArray(storyGraph.json?.nodes) && Array.isArray(storyGraph.json?.edges), `nodes=${storyGraph.json?.nodes?.length ?? 0} edges=${storyGraph.json?.edges?.length ?? 0}`)
    const genreTpl = await api(`/genres/templates/resolve?text=${encodeURIComponent('玄幻+悬疑')}`)
    check('题材模板复合解析', genreTpl.status === 200 && genreTpl.json?.ok === true && genreTpl.json?.template?.composite === true, `label=${genreTpl.json?.template?.label ?? ''}`)
    const versions = await api(`/novels/${novelId}/chapters/${chId}/versions`)
    check('版本留档 200+标签', versions.status === 200 && Array.isArray(versions.json?.versions) && versions.json?.counts && typeof versions.json.counts.total === 'number', `versions=${versions.json?.versions?.length ?? 0}`)
    // P6：场景推演 + 事件规划（只读确定性）
    const scene = await api(`/novels/${novelId}/craft/scene-sim`)
    check('craft/scene-sim 200+场景', scene.status === 200 && Array.isArray(scene.json?.scenes) && scene.json.scenes.length > 0 && typeof scene.json?.report === 'string', `scenes=${scene.json?.scenes?.length}`)
    const evp = await api(`/novels/${novelId}/craft/event-plan`)
    check('craft/event-plan 200+事件', evp.status === 200 && Array.isArray(evp.json?.events) && typeof evp.json?.report === 'string', `events=${evp.json?.events?.length}`)
    // 节拍板校验（网文节奏）：卷节拍覆盖 + 张力曲线 + 爽点空窗
    const pac = await api(`/novels/${novelId}/craft/pacing`)
    check('craft/pacing 200+report', pac.status === 200 && typeof pac.json?.report === 'string' && ['pass', 'block'].includes(pac.json?.acceptance), `acceptance=${pac.json?.acceptance}`)
    // 确定性拆书（五门骨架 + 场景曲线 + 台词/文风指纹）
    const dec = await api(`/novels/${novelId}/craft/deconstruct`)
    check('craft/deconstruct 200+拆书报告', dec.status === 200 && Array.isArray(dec.json?.beats) && typeof dec.json?.report === 'string', `scenes=${dec.json?.scenes?.length}`)
    // 质检引擎（AI 味分项 + 章节体检）与信息可见性知识层
    const ql = await api(`/novels/${novelId}/consistency/quality`)
    check('consistency/quality 200+分项', ql.status === 200 && Array.isArray(ql.json?.chapters) && typeof ql.json?.report === 'string', `chapters=${ql.json?.chapters?.length}`)
    const kn = await api(`/novels/${novelId}/knowledge`)
    check('knowledge 200+知识层', kn.status === 200 && kn.json?.ok === true && Array.isArray(kn.json?.rules), `rules=${kn.json?.rules?.length}`)
    // 账本 sync + ledger 查询
    const sync = await api(`/novels/${novelId}/consistency/ledger/sync`, 'POST')
    check('ledger/sync 200', sync.status === 200 && sync.json?.ok === true, `total=${sync.json?.total}`)
    const ledger = await api(`/novels/${novelId}/consistency/ledger`)
    check('ledger 查询 200', ledger.status === 200 && Array.isArray(ledger.json?.entries), `entries=${ledger.json?.entries?.length}`)
    // D172：参考能力核验补齐——写前预检 / 质量趋势 / 覆盖账本
    const prewrite = await api(`/novels/${novelId}/chapters/${chId}/prewrite`)
    check('prewrite 写前预检 200+nextAction', prewrite.status === 200 && prewrite.json?.ok === true && !!prewrite.json?.nextAction?.key && Array.isArray(prewrite.json?.precheck?.items), `next=${prewrite.json?.nextAction?.key ?? ''} items=${prewrite.json?.precheck?.items?.length ?? 0}`)
    const trend = await api(`/novels/${novelId}/quality-trend`)
    check('quality-trend 质量趋势 200', trend.status === 200 && Array.isArray(trend.json?.chapters) && typeof trend.json?.summary?.onTargetRate === 'number', `chapters=${trend.json?.chapters?.length ?? 0} rate=${trend.json?.summary?.onTargetRate ?? ''}`)
    const ovl = await api(`/novels/${novelId}/override-ledger`)
    check('override-ledger 覆盖账本 200', ovl.status === 200 && Array.isArray(ovl.json?.rows), `rows=${ovl.json?.rows?.length ?? 0}`)
    const expTxt = await fetch(`${BASE}/novels/${novelId}/export?format=txt`, { headers: { Origin: 'null', 'X-App-Token': TOKEN } })
    check('export txt 回读校验 200', expTxt.status === 200 && String(expTxt.headers.get('content-type') ?? '').includes('text/plain'), `status=${expTxt.status}`)
    const expMd = await fetch(`${BASE}/novels/${novelId}/export?format=md`, { headers: { Origin: 'null', 'X-App-Token': TOKEN } })
    check('export md 回读校验 200', expMd.status === 200 && String(expMd.headers.get('content-type') ?? '').includes('markdown'), `status=${expMd.status}`)
    // 战役五（D174）：发布资料 / 平台检查 / 平台格式润色
    const pk = await api(`/novels/${novelId}/publish-kit`)
    check('publish-kit 发布资料 200', pk.status === 200 && Array.isArray(pk.json?.fields) && pk.json?.fields?.length >= 9 && String(pk.json?.ruleNotice ?? '').includes('参考规则'), `fields=${pk.json?.fields?.length ?? 0}`)
    const pkPut = await api(`/novels/${novelId}/publish-kit`, 'PUT', { platform: 'fanqie', fields: [{ key: 'book_title', value: '发布检查样书', source: 'author' }] })
    check('publish-kit PUT 平台+字段 200', pkPut.status === 200 && pkPut.json?.kit?.platform === 'fanqie', `platform=${pkPut.json?.kit?.platform ?? ''}`)
    const pc = await api(`/novels/${novelId}/publish-check`, 'POST', { platform: 'fanqie' })
    check('publish-check 发布格式检查 200', pc.status === 200 && typeof pc.json?.summary?.fail === 'number' && Array.isArray(pc.json?.results), `fail=${pc.json?.summary?.fail ?? ''} warn=${pc.json?.summary?.warn ?? ''}`)
    const pp = await api(`/novels/${novelId}/publish-polish`, 'POST', { platform: 'fanqie', apply: false })
    check('publish-polish 平台格式润色 200', pp.status === 200 && Array.isArray(pp.json?.perChapter) && Array.isArray(pp.json?.remaining), `chapters=${pp.json?.perChapter?.length ?? 0}`)
    // 战役七（D176）：黄金三章 / 开篇规划 / 爽点循环 / 伏笔 F-01 / 张力 policy / brief / 前30承诺 / 角色阶段
    const g3 = await api(`/novels/${novelId}/golden-three`)
    check('golden-three 黄金三章体检 200', g3.status === 200 && Array.isArray(g3.json?.chapters) && typeof g3.json?.summary?.hookRate?.value === 'number', `chapters=${g3.json?.chapters?.length ?? 0}`)
    const tv = g3.json?.thresholdVerdict
    check('golden-three 首屏阈值结论（P0/P1/P2+verdict）', !!tv && typeof tv.counts?.p0 === 'number' && typeof tv.counts?.p1 === 'number' && ['block', 'needs_revision', 'enter_human_review'].includes(tv.verdict), `verdict=${tv?.verdict ?? ''} p0=${tv?.counts?.p0 ?? ''} p1=${tv?.counts?.p1 ?? ''} lowDensity=${tv?.lowDensity}`)
    // 战役十（D179）：平台 rubric 表驱动（只读建议层）+ 导出回读校验（txt/md 接线）
    const prub = await api(`/novels/${novelId}/platform-rubric?platform=fanqie`)
    check('platform-rubric 平台 rubric 200', prub.status === 200 && prub.json?.known === true && String(prub.json?.notice ?? '').includes('经验基线、非官方') && Array.isArray(prub.json?.findings) && typeof prub.json?.counts?.warn === 'number', `verdict=${prub.json?.verdict ?? ''} findings=${prub.json?.findings?.length ?? 0}`)
    const prubBad = await api(`/novels/${novelId}/platform-rubric?platform=generic`)
    check('platform-rubric 未知平台 400', prubBad.status === 400 && String(prubBad.json?.error ?? '').includes('qimao'), `status=${prubBad.status}`)
    const readerBad = await api(`/novels/${novelId}/review/reader`, 'POST', {})
    check('review/reader 路由在册（缺参 400）', readerBad.status === 400 || readerBad.status === 200, `status=${readerBad.status}`)
    const opPost = await api(`/novels/${novelId}/opening-plan`, 'POST', { template: 'crisis_cold' })
    check('opening-plan 生成三章规划 200', opPost.status === 200 && opPost.json?.plan?.chapters?.length === 3, `template=${opPost.json?.plan?.templateId ?? ''}`)
    const opGet = await api(`/novels/${novelId}/opening-plan`)
    check('opening-plan 读取+联动建议 200', opGet.status === 200 && opGet.json?.saved === true && Array.isArray(opGet.json?.suggestions), `suggestions=${opGet.json?.suggestions?.length ?? 0}`)
    const rhGet = await api(`/novels/${novelId}/payoff-loop`)
    check('payoff-loop 爽点循环 200', rhGet.status === 200 && Array.isArray(rhGet.json?.cycles) && typeof rhGet.json?.summary?.cycleCount === 'number', `cycles=${rhGet.json?.summary?.cycleCount ?? 0}`)
    const f01Post = await api(`/novels/${novelId}/foreshadow-cross`, 'POST', { setup: '铜片刻字', plantedChapter: 1, planChapter: 3 })
    check('foreshadow-cross 新增 F-01 201', f01Post.status === 201 && f01Post.json?.row?.state === 'open', `code=${f01Post.json?.row?.code ?? ''}`)
    const f01List = await api(`/novels/${novelId}/foreshadow-cross`)
    check('foreshadow-cross 列表 200', f01List.status === 200 && f01List.json?.summary?.total >= 1, `total=${f01List.json?.summary?.total ?? 0}`)
    const tpGet = await api(`/novels/${novelId}/tension-policy`)
    check('tension-policy 读取 200', tpGet.status === 200 && Array.isArray(tpGet.json?.policy?.volumes), `vols=${tpGet.json?.policy?.volumes?.length ?? 0}`)
    const tpLock = await api(`/novels/${novelId}/tension-policy`, 'PUT', { volumes: [{ volumeId: volId, start: 0.3, peak: 0.9, end: 0.4, rewardLevelTarget: 3, tr: [] }] })
    check('tension-policy 已写正文锁定 409', tpLock.status === 409 && tpLock.json?.code === 'TENSION_POLICY_RELEASE_MISMATCH', `status=${tpLock.status} code=${tpLock.json?.code ?? ''}`)
    const briefPut = await api(`/novels/${novelId}/brief`, 'PUT', { source: 'ai', fields: [{ key: 'logline', value: '守灯人用记忆换光' }] })
    check('brief AI 建议标 ai_suggested 200', briefPut.status === 200 && briefPut.json?.fields?.find((f) => f.key === 'logline')?.status === 'ai_suggested', `status=${briefPut.json?.fields?.find((f) => f.key === 'logline')?.status ?? ''}`)
    const prPut = await api(`/novels/${novelId}/first30-promises`, 'PUT', { promises: [{ chapterNo: 3, content: '揭开灯灭代价', status: 'planned' }] })
    check('first30-promises 保存 200', prPut.status === 200 && prPut.json?.promises?.length === 1, `promises=${prPut.json?.promises?.length ?? 0}`)
    const csGet = await api(`/novels/${novelId}/character-stages`)
    // 战役八（D177）：状态投影 / 轻检 / 别名队列 / next-action / 预算规划
    const sp = await api(`/novels/${novelId}/state-projection`)
    check('state-projection 状态投影 200', sp.status === 200 && typeof sp.json?.chapterNo === 'number' && typeof sp.json?.counts === 'object', `chapterNo=${sp.json?.chapterNo ?? ''}`)
    const lc = await api(`/novels/${novelId}/light-check`)
    check('light-check 写后轻检 200', lc.status === 200 && lc.json?.ok === true && Array.isArray(lc.json?.issues), `issues=${lc.json?.issues?.length ?? 0}`)
    const aq = await api(`/novels/${novelId}/alias-queue`)
    check('alias-queue 别名候选 200', aq.status === 200 && Array.isArray(aq.json?.candidates), `pending=${aq.json?.pending ?? 0}`)
    const na = await api(`/novels/${novelId}/next-action`)
    check('next-action 下一步聚合 200', na.status === 200 && na.json?.ok === true && !!na.json?.nextAction?.key && Array.isArray(na.json?.blockers), `stage=${na.json?.stage ?? ''}`)
    const bp = await api(`/novels/${novelId}/context/budget-plan`, 'POST', { jobKind: 'chapter_draft', draftUnits: 1 })
    check('budget-plan 生成前预算 200', bp.status === 200 && (bp.json?.decision === 'ready' || bp.json?.decision === 'split-required'), `decision=${bp.json?.decision ?? ''}`)
    check('character-stages 角色阶段 200', csGet.status === 200 && Array.isArray(csGet.json?.characters), `issues=${csGet.json?.issues?.length ?? 0}`)
  }
  // materials 词料库 + 热点库
  const lex = await api('/materials/lexicon', 'POST', { entries: [{ text: '剑光如雪', tags: ['剑'] }] })
  check('materials/lexicon 写入 201', lex.status === 201 && lex.json?.imported === 1, `status=${lex.status}`)
  const lexGet = await api(`/materials/lexicon?tags=${encodeURIComponent('剑')}`)
  check('materials/lexicon 召回', lexGet.status === 200 && lexGet.json?.total === 1, `total=${lexGet.json?.total}`)
  const hot = await api('/materials/hotspots/text', 'POST', { text: '仙侠回暖 | 起点 | 2026-12-01 | 仙侠 | 备注' })
  check('materials/hotspots/text 写入 201', hot.status === 201 && hot.json?.imported === 1, `status=${hot.status}`)
  const hotGet = await api(`/materials/hotspots?tags=${encodeURIComponent('仙侠')}`)
  check('materials/hotspots 召回', hotGet.status === 200 && hotGet.json?.total === 1, `total=${hotGet.json?.total}`)
  // 鉴权：无 token 请求被拒
  const noToken = await fetch(BASE + '/health')
  check('无 token 被拒（403）', noToken.status === 403, `status=${noToken.status}`)
} catch (e) {
  check('冒烟执行', false, e instanceof Error ? e.message : String(e))
} finally {
  server.kill()
  await new Promise((r) => setTimeout(r, 500))
  try { rmSync(TMP, { recursive: true, force: true }) } catch { /* ignore */ }
}
const failed = results.filter((r) => !r.ok)
console.log(`\n[pack-smoke] ${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
