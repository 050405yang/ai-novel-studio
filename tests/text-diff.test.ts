// 句/行级精确对比（quality/text-diff）：Myers diff + hunks + 超限返回 undefined
import { describe, expect, it } from 'vitest'
import { tokenizeSentences, tokenizeLines, diffSentences, diffLines, summarizeChanges, buildHunks } from '../server/src/services/consistency/quality/textDiff'

describe('quality/textDiff（句/行级精确对比）', () => {
  it('tokenize：中文句切保留标点；行切保留换行', () => {
    expect(tokenizeSentences('他走了。她笑了！')).toEqual(['他走了。', '她笑了！'])
    expect(tokenizeLines('a\nb')).toEqual(['a\n', 'b'])
  })

  it('diffSentences：识别改动/新增/删除句；相同文本全部未改动', () => {
    const changes = diffSentences('他走了。她笑了。', '他走了。她哭了。')!
    const sum = summarizeChanges(changes)
    expect(sum.computable).toBe(true)
    expect(sum.changedSentences).toBeGreaterThan(0)
    expect(sum.addedSentences).toBeGreaterThan(0)
    expect(sum.removedSentences).toBeGreaterThan(0)

    const same = diffSentences('一样。', '一样。')!
    expect(same.every((c) => !c.added && !c.removed)).toBe(true)
  })

  it('buildHunks：输出 before/after 成对文本并带上下文', () => {
    const changes = diffLines('第一行\n第二行\n第三行', '第一行\n第二行改\n第三行')!
    const hunks = buildHunks(changes, { context: 1 })
    expect(hunks.length).toBeGreaterThan(0)
    expect(hunks[0].before).toContain('第二行')
    expect(hunks[0].after).toContain('第二行改')
    expect(hunks[0].removed).toBe(1)
    expect(hunks[0].added).toBe(1)
  })

  it('maxEditLength 超限返回 undefined（不抛错）；summarize 标 computable=false', () => {
    const a = 'aaaa'
    const b = 'bbbb'
    expect(diffSentences(a, b, { maxEditLength: 1 })).toBeUndefined()
    expect(summarizeChanges(undefined).computable).toBe(false)
    expect(buildHunks(undefined)).toEqual([])
  })
})
