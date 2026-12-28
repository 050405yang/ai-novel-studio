import { expect, it } from 'vitest'
import { analyzeReferenceText, splitReferenceChapters } from '../server/src/services/craft/referenceStudy'
import { precheckReference } from '../server/src/services/reference/analyze'
import { analyzeCooccurrence } from '../server/src/services/consistency/relation/cooccur'

it('标题支持缩进和 Markdown，标题太长时仍计入正文', () => {
  const long = '第三章 ' + '春'.repeat(41)
  const source = ' \t## 第一章  春雨 \r\n水涨。\n第二节' + ' '.repeat(90) + '月亮\n夜深。\n' + long
  expect(splitReferenceChapters(source)).toEqual([
    { title: '第一章  春雨', body: '水涨。' },
    { title: '第二节' + ' '.repeat(90) + '月亮', body: '夜深。\n' + long }
  ])
})

it('导入章节保留空行、全角缩进和换行符对应的原始偏移', () => {
  const input = '\n\n　第一章 春雨\r\n岸边。\n\n\t第2回 返航\n钟声。'
  const result = precheckReference('示例.txt', input)
  expect(result.chapters.map(c => c.title)).toEqual(['第一章 春雨', '第2回 返航'])
  expect(result.chapters.map(c => c.start)).toEqual([input.indexOf('第一章'), input.indexOf('第2回')])
  expect(result.chapters[0].end).toBe(result.chapters[1].start)
})

it('中英文引号按配对区间计算，忽略末尾未闭合的引语', () => {
  const text = '“甲乙”说「丙」"丁"“未完'
  expect(analyzeReferenceText(text).chapters[0].dialogueRatio).toBe(Number((4 / text.length).toFixed(2)))
  expect(analyzeReferenceText('““未闭合').chapters[0].dialogueRatio).toBe(0)
})

it('关系图按整段统计，并限制趋势序列长度', () => {
  const index = new Map([['阿林', '阿林'], ['阿明', '阿明']])
  const chapters = [{ number: 1, text: '阿林看见阿明。' }]
  for (const [requested, expected] of [[4.5, 4], [2, 2], [20, 12], [NaN, 5], [-1, 2]]) {
    const graph = analyzeCooccurrence({ chapters, index, trendSegments: requested })
    expect(graph.segments).toBe(expected)
    expect(graph.pairs[0].trend).toHaveLength(expected)
    expect(graph.pairs[0].trend[0]).toBeGreaterThan(0)
  }
})
