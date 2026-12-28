// D166：修复 CodeMirror 更新监听里误把 ChangeSet.inserted（内部数组）当字符串导致
// `text.match is not a function` 的问题；改走 iterChanges 逐条统计插入文本。
import { describe, expect, it } from 'vitest'
import { ChangeSet } from '@codemirror/state'
import { countInsertedCjk } from '../client/src/pages/chapter/types'

describe('D166 countInsertedCjk（CodeMirror update listener 字数统计）', () => {
  it('真实 ChangeSet：统计插入文本中的中文字数（不读 inserted 内部数组）', () => {
    const set = ChangeSet.of([{ from: 0, insert: 'abc 你好，世界' }], 0)
    expect(countInsertedCjk(set)).toBe(4)
  })

  it('多段变更与删除：只累加插入的中文字符', () => {
    const doc = '林晚雨夜'
    const set = ChangeSet.of(
      [{ from: 0, to: 1, insert: '陈' }, { from: 3, insert: '账本' }],
      doc.length
    )
    expect(countInsertedCjk(set)).toBe(3)
  })

  it('无中文插入返回 0', () => {
    const set = ChangeSet.of([{ from: 0, insert: 'hello' }], 0)
    expect(countInsertedCjk(set)).toBe(0)
  })
})
