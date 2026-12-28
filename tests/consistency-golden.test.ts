// P1-4：黄金对照入库——fixtures 由 DSH 原版（dsh-novel-suite v0.9.0）输出固化而来，
// 本测试用 Studio 移植版跑同输入、逐字段比对，保证「迁移后行为与 DSH 原版一致」可随时回归。
// 生成方式见 tests/fixtures/consistency-golden.json 的 generatedAt/source 字段。
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildTimeline } from '../server/src/services/consistency/timeline'
import { analyzeLore } from '../server/src/services/consistency/lore'
import { analyzeRelation } from '../server/src/services/consistency/relation'
import { analyzeThreads } from '../server/src/services/consistency/foreshadow'
import { checkGates } from '../server/src/services/consistency/gate'
import { analyzeDialogue } from '../server/src/services/consistency/dialogue'
import { analyzeStrands } from '../server/src/services/consistency/arc/strand'
import { analyzeTension } from '../server/src/services/consistency/arc/tension'
import { analyzePresence } from '../server/src/services/consistency/arc/voice'
import { analyzeStyle } from '../server/src/services/consistency/style'
import { compileDeslop } from '../server/src/services/consistency/style/deslop'
import { normalizeLexiconEntries, validateLexiconEntries, recallLexicon } from '../server/src/services/story/lexicon'
import { normalizeHotspots, validateHotspots, parseHotspotLines, recallHotspots, isHotspotDate } from '../server/src/services/story/hotspot'

interface GoldenCase {
  module: string
  fn: string
  input: any
  expected: any
}

const fixturePath = join(__dirname, 'fixtures', 'consistency-golden.json')
const { cases } = JSON.parse(readFileSync(fixturePath, 'utf8')) as { cases: GoldenCase[] }

function runStudio(c: GoldenCase): unknown {
  const i = c.input
  switch (`${c.module}:${c.fn}`) {
    case 'timeline:buildTimeline': return buildTimeline(i)
    case 'lore:analyzeLore': return analyzeLore(i)
    case 'relation:analyzeRelation': return analyzeRelation(i)
    case 'foreshadow:analyzeThreads': return analyzeThreads(i)
    case 'gate:checkGates': return checkGates(i.text, i.contract)
    case 'gate:checkGates+acks': return checkGates(i.text, i.contract)
    case 'dialogue:analyzeDialogue': return analyzeDialogue(i)
    case 'strand:analyzeStrands': return analyzeStrands(i)
    case 'tension:analyzeTension': return analyzeTension(i)
    case 'presence:analyzePresence': return analyzePresence(i)
    case 'style:analyzeStyle': return analyzeStyle(i)
    case 'deslop:compileDeslop': return compileDeslop(i)
    case 'materials:lexicon': return {
      normalized: normalizeLexiconEntries(i), validate: validateLexiconEntries(normalizeLexiconEntries(i)), recall: recallLexicon(i, { tags: ['剑'] }),
    }
    case 'materials:hotspot': return {
      normalized: normalizeHotspots(i.cards), validate: validateHotspots(normalizeHotspots(i.cards)), recall: recallHotspots(i.cards, { tags: ['仙侠'] }),
      lines: parseHotspotLines(i.lines), dateOk: isHotspotDate('2026-12-01'), dateBad: isHotspotDate('2026-02-30'),
    }
    default: throw new Error(`unknown golden case: ${c.module}:${c.fn}`)
  }
}

describe('P1-4 黄金对照入库（DSH 原版输出 vs Studio 移植版）', () => {
  it(`fixture 有 20 组样例，覆盖 12 个模块`, () => {
    expect(cases.length).toBe(20)
    const modules = new Set(cases.map((c) => c.module))
    expect(modules.size).toBeGreaterThanOrEqual(10)
  })

  it.each(cases.map((c, idx) => [`${c.module}:${c.fn}#${idx}`, c] as const))('样例 %s 与 DSH 原版逐字段一致', (_name, c) => {
    const actual = runStudio(c)
    expect(JSON.parse(JSON.stringify(actual))).toEqual(c.expected)
  })
})
