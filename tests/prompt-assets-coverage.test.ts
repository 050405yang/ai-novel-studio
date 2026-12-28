// 战役八（D177）：提示词资产 100% 覆盖扫描（LLM 调用点必须有 prompt_asset 来源或显式保留）
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { TASK_PROMPT_SEEDS } from '../server/src/prompts/taskAssets'
import { SETTLE_PROMPT_SEEDS } from '../server/src/prompts/seedAssets'

// 显式保留清单：仅用户自行输入的模板试跑（不是系统提示词，资产化会覆盖用户输入）
const KEPT_HARDCODED = new Set<string>(['server/src/routes/prompts.ts'])
// 战役九（D178）：7 条沉淀提取提示词为「预留资产」——已种入、未接 LLM，当前确定性实现不读取
// 战役十一（D180）：settle_chapter_summary 已接 LLM（services/settle/extractLlm.ts，显式 scope.llm:true），移出预留白名单（7→6）
// D181：伏笔与时间线事件也在显式开启时读取既有模板。
const RESERVED_SETTLE_ASSETS: string[] = []
const WIRED_SETTLE_ASSETS = ['settle_chapter_summary', 'settle_foreshadow', 'settle_timeline_event', 'settle_world_fact', 'settle_character_update', 'settle_character_relation', 'settle_memory_entry']

function listTs(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...listTs(p))
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts')) out.push(p)
  }
  return out
}

describe('提示词资产覆盖率扫描', () => {
  const root = path.resolve('server/src')
  const callRe = /callLlm(?:Json)?(?:<[\s\S]*?>)?\(\s*db,\s*'[^']+',\s*\{/g
  const assetRe = /promptKey:|getSystemPrompt\(|getPromptTemplate\(|assetPrompt\(|renderPromptTemplate\(|generate[A-Z]\w*Prompt\(|buildGeneratePrompt\(|build(?:ChapterWrite|ChapterReview|Backfill|Fix|Patch|HubSystem|Step|Publish)\w*Context|buildHubSystemPrompt|buildStepPrompt|generateRefinePrompt|renderContextPrompt|buildWriteContext|injectGuidance\(/
  const sites: Array<{ file: string; line: number; assetized: boolean; kept: boolean }> = []
  for (const abs of listTs(root)) {
    const file = path.relative(path.resolve('.'), abs).replace(/\\/g, '/')
    const text = fs.readFileSync(abs, 'utf8')
    let m: RegExpExecArray | null
    callRe.lastIndex = 0
    while ((m = callRe.exec(text))) {
      const line = text.slice(0, m.index).split('\n').length
      // 找所在顶层函数/路由处理块的起点（避免只看邻近窗口漏掉函数前部构建的上下文）
      const before = text.slice(0, m.index)
      const anchors = ['\nexport function ', '\nfunction ', '\nconst ', '\nrouter.'].map((a) => before.lastIndexOf(a))
      const start = anchors.some((x) => x > 0) ? Math.max(...anchors) : Math.max(0, m.index - 2500)
      const block = text.slice(start, m.index + m[0].length + 1500)
      sites.push({ file, line, assetized: assetRe.test(block), kept: KEPT_HARDCODED.has(file) })
    }
  }
  it('扫描到 70+ 调用点，且每个调用点都有 prompt_asset 来源或位于显式保留清单', () => {
    expect(sites.length).toBeGreaterThanOrEqual(70)
    const missing = sites.filter((s) => !s.assetized && !s.kept)
    expect(missing.map((s) => `${s.file}:${s.line}`)).toEqual([])
  })
  it('保留清单仅限用户输入模板（routes/prompts.ts）；任务资产 31 条均 ≥300 字', () => {
    expect([...KEPT_HARDCODED]).toEqual(['server/src/routes/prompts.ts'])
    const keys = Object.keys(TASK_PROMPT_SEEDS)
    expect(keys.length).toBe(31)
    for (const k of keys) expect(TASK_PROMPT_SEEDS[k].length, k).toBeGreaterThanOrEqual(300)
  })
  it('预留资产白名单：七条沉淀提示词均有消费点（D183 2→0）', () => {
    expect(RESERVED_SETTLE_ASSETS.length).toBe(0)
    expect(WIRED_SETTLE_ASSETS).toHaveLength(7)
    for (const key of RESERVED_SETTLE_ASSETS) expect(Object.prototype.hasOwnProperty.call(SETTLE_PROMPT_SEEDS, key), key).toBe(true)
    for (const key of WIRED_SETTLE_ASSETS) expect(RESERVED_SETTLE_ASSETS.includes(key), key).toBe(false)
  })
  it('已接线沉淀资产：摘要、伏笔、时间线、世界事实、角色更新、关系与记忆在种子中且 7 条 settle_* 种子仍齐全', () => {
    expect(WIRED_SETTLE_ASSETS).toEqual(['settle_chapter_summary', 'settle_foreshadow', 'settle_timeline_event', 'settle_world_fact', 'settle_character_update', 'settle_character_relation', 'settle_memory_entry'])
    expect(new Set([...WIRED_SETTLE_ASSETS, ...RESERVED_SETTLE_ASSETS]).size).toBe(7)
    for (const key of WIRED_SETTLE_ASSETS) expect(Object.prototype.hasOwnProperty.call(SETTLE_PROMPT_SEEDS, key), key).toBe(true)
    expect([...WIRED_SETTLE_ASSETS].sort()).toEqual(Object.keys(SETTLE_PROMPT_SEEDS).sort())
    expect(Object.keys(SETTLE_PROMPT_SEEDS).filter((k) => k.startsWith('settle_')).length).toBe(7)
  })
  it('失败可检测：模拟一个硬编码调用点会被扫描判为未覆盖', () => {
    const fake = "await callLlmJson(db, 'extraction', { messages: [{ role: 'user', content: '硬编码提示词' }] })"
    callRe.lastIndex = 0
    const m = callRe.exec(fake)
    expect(m).toBeTruthy()
    const block = fake.slice(Math.max(0, (m?.index ?? 0) - 2500), (m?.index ?? 0) + (m?.[0].length ?? 0) + 1500)
    expect(assetRe.test(block)).toBe(false)
  })
})
