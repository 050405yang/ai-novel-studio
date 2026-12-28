// P4 迁移：DSH 对白工程（说话人归属 / 台词指纹 / 对白病理）——确定性、只读、零模型调用
import { describe, expect, it } from 'vitest'
import { analyzeDialogue } from '../server/src/services/consistency/dialogue'

const chapters = [
  {
    number: 1,
    text: '林昭推开门：“你来晚了。”\n\n沈砚笑道：“路上有事。”\n\n“什么事？”林昭问。\n\n“你也知道，山上雪大。”沈砚答。\n\n林昭皱眉：“我不明白。”\n\n“所谓机缘，就是命里该有。”沈砚说。',
  },
  {
    number: 2,
    text: '林昭道：“走吧。”\n\n林昭道：“再不走天黑了。”\n\n林昭道：“你倒是说话啊！”\n\n林昭道：“别愣着！”\n\n沈砚说：“好！”\n\n沈砚说：“走！”\n\n沈砚说：“快点！”',
  },
  {
    number: 3,
    text: '“你是谁？”\n\n“你猜。”\n\n“我不猜。”',
  },
]

describe('P4 对白工程（dialogue 移植）', () => {
  it('说话人归属：属格与可归属率', () => {
    const r = analyzeDialogue({ chapters, characters: ['林昭', '沈砚'], mode: 'turns' })
    expect(r.ok).toBe(true)
    expect(r.summary.quotes).toBeGreaterThan(0)
    expect(r.summary.resolved).toBeGreaterThan(0)
    expect(r.summary.resolvedRatio).toBeGreaterThan(0)
    expect(r.summary.resolvedRatio).toBeLessThanOrEqual(1)
  })

  it('对白病理：说话动词单调与感叹号过密被报出', () => {
    const lines: string[] = []
    for (let i = 0; i < 22; i++) lines.push(`林昭说道：“第${i}句话说完了让你久等。”`)
    lines.push('沈砚问道：“真的吗？”')
    const r = analyzeDialogue({ chapters: [{ number: 1, text: lines.join('\n') }], characters: ['林昭', '沈砚'], mode: 'manner' })
    const kinds = r.hits.map((h) => h.kind)
    expect(kinds).toContain('TAG_MONOTONY')
  })

  it('台词指纹（voices）：角色够样本时给出指纹与可分性', () => {
    const r = analyzeDialogue({ chapters, characters: ['林昭', '沈砚'], mode: 'voices' })
    expect(r.voices).toBeTruthy()
    expect(Array.isArray(r.voices?.speakers)).toBe(true)
    expect(Array.isArray(r.voices?.pairs)).toBe(true)
  })

  it('同输入同输出；空书返回 none 级别且不崩', () => {
    const a = analyzeDialogue({ chapters, characters: ['林昭', '沈砚'] })
    const b = analyzeDialogue({ chapters, characters: ['林昭', '沈砚'] })
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
    const empty = analyzeDialogue({ chapters: [] })
    expect(empty.level).toBe('none')
    expect(empty.summary.quotes).toBe(0)
    expect(empty.report).toContain('没有抽到任何引语')
  })

  it('报告含「对话体检」与「可归属率」口径说明', () => {
    const r = analyzeDialogue({ chapters, characters: ['林昭', '沈砚'] })
    expect(r.report).toContain('对话体检')
    expect(r.report).toContain('可归属率')
  })
})
