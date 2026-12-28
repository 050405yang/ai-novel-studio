import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { callLlmJson, extractJson } from '../server/src/services/jsonSafe'
import { callLlm } from '../server/src/services/llm/caller'
import { parseForeshadowCandidates } from '../server/src/services/settle/extractLlm'

// 单独测原始文本的解析链，底层网络调用始终被替换。
vi.mock('../server/src/services/llm/caller', () => ({ callLlm: vi.fn() }))

describe('D181 沉淀提示词要求顶层数组，抽取 JSON 时保留外层结构', () => {
  it.each([
    [{ kind: 'chapter_summary', payload: { summary: '单条' } }],
    [{ kind: 'foreshadow' }, { kind: 'foreshadow' }]
  ].map((items) => ({ items })))('保留单条或多条对象数组 $items', ({ items }) => {
    const raw = JSON.stringify(items)
    expect(JSON.parse(extractJson(raw))).toEqual(items)
    expect(JSON.parse(extractJson('输出如下：' + raw + '。'))).toEqual(items)
    expect(JSON.parse(extractJson('[提示] ' + raw))).toEqual(items)
  })

  it('兼容空数组、嵌套数组、围栏和带说明的对象', () => {
    expect(extractJson(' [] ')).toBe('[]')
    expect(extractJson('输出 {"items":[{"note":"[记录]"}]} 完成')).toBe('{"items":[{"note":"[记录]"}]}')
    expect(extractJson('[提示] 输出 {"items":[]}')).toBe('{"items":[]}')
    expect(extractJson('```json\n[{"a":1}]\n```')).toBe('[{"a":1}]')
    expect(extractJson('```JSON\n[{"a":1}]\n```')).toBe('[{"a":1}]')
    expect(extractJson('[提示] []')).toBe('[]')
    expect(extractJson('[["[方括号]"], {"内容":"}"}]')).toBe('[["[方括号]"], {"内容":"}"}]')
    expect(extractJson('提示 [1,true,null] 完')).toBe('[1,true,null]')
  })

  it('原始非空数组与空数组均在第一次响应通过 JSON 和伏笔字段校验', async () => {
    const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
    try {
      applyMigrations(db)
      seedIfEmpty(db)
      const item = { kind: 'foreshadow', payload: { content: '旧木盒的来历' }, evidenceQuote: '那只楠木盒很旧。' }
      for (const items of [[item], []]) {
        vi.mocked(callLlm).mockReset().mockResolvedValue({
          content: JSON.stringify(items), truncated: false, degraded: false, model: 'mock', provider: 'mock',
          usage: { input: 0, output: 0, cacheHit: 0, cacheMiss: 0 }
        })
        const parsed = await callLlmJson(db, 'extraction', {
          messages: [{ role: 'user', content: 'JSON' }], maxTokens: 800
        }, parseForeshadowCandidates, 'settle-foreshadow')
        expect(parsed).toMatchObject(items)
        expect(callLlm).toHaveBeenCalledTimes(1)
      }
    } finally {
      db.close()
    }
  })
})
