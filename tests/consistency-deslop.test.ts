// P5 迁移：DSH 「去 AI 味」改写工作台（确定性诊断 → 可执行指令清单；不自动改稿）
import { describe, expect, it } from 'vitest'
import { compileDeslop } from '../server/src/services/consistency/style/deslop'

const chapters = [
  { number: 1, text: '他心中一动，不由自主地笑了。虽然他嘴上不说，但是心里明白。\n\n他忽然感到一阵紧张。\n\n「不是逃避，而是选择。」他说道。'.repeat(2) },
  { number: 2, text: '众人不禁倒吸一口凉气。空气仿佛凝固了。\n\n「众所周知，实力为尊。」长老缓缓道。\n\n一种莫名的压迫感涌上心头。'.repeat(2) },
]

describe('P5 去 AI 味工作台（deslop 移植）', () => {
  it('有命中时给出指令清单与 brief', () => {
    const r = compileDeslop({ chapters })
    expect(r.ok).toBe(true)
    expect(r.chapters).toBe(2)
    expect(r.instructions.length).toBeGreaterThan(0)
    expect(r.brief).toContain('去 AI 味改写 brief')
    expect(r.report).toContain('去味工作台')
    expect(r.protect.length).toBeGreaterThan(0)
  })

  it('三级强度按命中数自动选（≥30 重度 / ≥10 中度 / 其余轻度），可显式指定', () => {
    const auto = compileDeslop({ chapters })
    expect(['light', 'medium', 'heavy']).toContain(auto.level.key)
    const light = compileDeslop({ chapters, level: 'light' })
    expect(light.level.key).toBe('light')
    expect(light.passes.length).toBe(1)
    const heavy = compileDeslop({ chapters, level: 'heavy' })
    expect(heavy.passes.length).toBe(3)
  })

  it('空输入 ok:false；同输入同输出', () => {
    expect(compileDeslop({ chapters: [] }).ok).toBe(false)
    expect(JSON.stringify(compileDeslop({ chapters }))).toBe(JSON.stringify(compileDeslop({ chapters })))
  })
})
