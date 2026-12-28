// P5 迁移：DSH style 文风体检（二十维指纹 + 基线偏离 + AI 味离散命中 + 跨章收尾装置）——确定性、只读、零模型调用
import { describe, expect, it } from 'vitest'
import { analyzeStyle } from '../server/src/services/consistency/style'

const chapters = [
  { number: 1, text: '三月初七，林昭到了青云山。山风很冷。他缩了缩脖子，抬眼望去，只见云雾翻涌。\n\n「你来晚了。」沈砚说。\n\n林昭没有说话。他握紧手里的剑，一步一步走进山门。' },
  { number: 2, text: '夜里，林昭翻来覆去睡不着。他忽然听见门外有动静。\n\n「谁？」他低声问。\n\n沈砚推门进来，摇了摇头。「别出声。」\n\n林昭点了点头。' },
  { number: 3, text: '第二天一早，两人沿着山路往上走。林昭不时回头张望。\n\n「怕什么。」沈砚淡淡地说。\n\n林昭没有回答。他的脚尖踢在一块石头上，踉跄了一下。' },
  { number: 4, text: '到了山顶，雾散了。林昭心中一动，仿佛看见了什么。\n\n「那是……」他喃喃道。\n\n沈砚没有说话。他接着往前面走去。' },
  { number: 5, text: '山风呼啸。林昭握紧了拳头。他忽然感到一阵紧张，心跳得厉害。\n\n「走。」沈砚说。\n\n林昭点了点头，跟了上去。' },
  { number: 6, text: '穿过松林，眼前豁然开朗。林昭不由得停住脚步。\n\n「这里就是青云深谷？」他忍不住问。\n\n沈砚微微点头。' },
]

describe('P5 文风体检（style 移植）', () => {
  it('返回二十维指纹与基线（前 N 章自校准）', () => {
    const r = analyzeStyle({ chapters })
    expect(r.ok).toBe(true)
    expect(r.fingerprint).toBeTruthy()
    expect(r.baseline).toBeTruthy()
    expect(Object.keys(r.baseline?.values ?? {}).length).toBe(20)
    expect(r.report).toContain('文风体检')
  })

  it('mode=calibrate 返回基线 JSON 与可读文本', () => {
    const r = analyzeStyle({ chapters, mode: 'calibrate' })
    expect(r.level).toBe('calibrate')
    expect(r.baseline?.bands).toBeTruthy()
    expect(r.report).toContain('文风基线')
  })

  it('mode=flavor 命中 AI 味（模板句/套话/情绪直写）', () => {
    const r = analyzeStyle({
      chapters: [{ number: 1, text: '他心中一动，不由自主地笑了。虽然他嘴上不说，但是心里明白。\n\n他忽然感到一阵紧张。\n\n「不是逃避，而是选择。」他说道。'.repeat(3) }],
      mode: 'flavor',
    })
    expect(r.ok).toBe(true)
    expect(r.chapters.length).toBeGreaterThan(0)
    expect(r.chapters[0].hits.length).toBeGreaterThan(0)
  })

  it('同输入同输出；空书返回 ok:false', () => {
    expect(JSON.stringify(analyzeStyle({ chapters }))).toBe(JSON.stringify(analyzeStyle({ chapters })))
    const empty = analyzeStyle({ chapters: [] })
    expect(empty.ok).toBe(false)
  })
})
