// P5：候选稿差异化角度增强——在既有 情节/氛围/关系 三角度上补「角色视角」「信息差」两角度（借鉴多视角改写/有限 POV 先例）
// 参考：Every Prompt「Multi-Perspective Scene Rewrite」、EntangledText「tight POV filter」、Sudowrite 连续性文档（思路借鉴，非代码移植）。
import { describe, it, expect } from 'vitest'
import { CANDIDATE_ANGLES } from '../server/src/services/chapterGeneration/candidates'

describe('CANDIDATE_ANGLES 增强（P5）', () => {
  it('共 5 条、互不重复，且保留原三角度', () => {
    expect(CANDIDATE_ANGLES.length).toBe(5)
    expect(new Set(CANDIDATE_ANGLES.map((s) => s.trim())).size).toBe(5)
    expect(CANDIDATE_ANGLES.join('\n')).toMatch(/冲突|情节/)
    expect(CANDIDATE_ANGLES.join('\n')).toMatch(/氛围|细节/)
    expect(CANDIDATE_ANGLES.join('\n')).toMatch(/人物关系|情感/)
  })

  it('含「角色视角」角度：只写该角色知道/看到的（有限视角）', () => {
    expect(CANDIDATE_ANGLES.some((s) => /视角/.test(s))).toBe(true)
  })

  it('含「信息差」角度：角色之间或读者与角色之间信息不同步', () => {
    expect(CANDIDATE_ANGLES.some((s) => /信息差/.test(s))).toBe(true)
  })
})
