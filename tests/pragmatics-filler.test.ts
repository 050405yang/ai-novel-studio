// 语用层六类机制细维度（pragmatics）+ 番茄「注水套路」专项词表（fillerPatterns）
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { checkPragmatics, PRAGMATIC_MECHANISMS } from '../server/src/services/consistency/quality/pragmatics'
import { checkFillerPatterns, FILLER_CATEGORIES } from '../server/src/services/consistency/quality/fillerPatterns'
import { checkQuality } from '../server/src/services/consistency/quality/engine'
import { listConsistencyIssues } from '../server/src/services/consistency/issues'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

describe('语用层六类机制 checkPragmatics', () => {
  it('六类机制元数据齐全（与调研报告语用层六类机制对应）', () => {
    expect(PRAGMATIC_MECHANISMS.map((m) => m.key)).toEqual(['mitigate', 'hedge', 'avoid', 'irony', 'power', 'infodiff'])
    for (const m of PRAGMATIC_MECHANISMS) {
      expect(m.finer.length).toBeGreaterThanOrEqual(2)
      expect(m.conStory.length).toBeGreaterThan(0)
      expect(m.skill.length).toBeGreaterThan(0)
    }
  })

  it('① 弱化/隐瞒：说破（字面化）与缺反差证据分别命中；有反常动作时不报', () => {
    const flat = checkPragmatics('「妈最近身体有点不舒服，就是轻微感冒，不用担心。」')
    expect(flat.some((i) => i.code === 'PRAG_MITIGATE_EXPLAINED')).toBe(true)

    const bare = checkPragmatics('「我没事，就是有点不舒服。」他低头看手机。')
    expect(bare.some((i) => i.code === 'PRAG_MITIGATE_NO_COUNTER')).toBe(true)

    const good = checkPragmatics('「我没事，就是有点不舒服。」他说话时手在抖，把药瓶往袖子里藏了藏。')
    expect(good.some((i) => i.code === 'PRAG_MITIGATE_NO_COUNTER')).toBe(false)
  })

  it('② 试探/面子：自我分析说破、叠用缺行动反差、性格基线×笃定措辞失真', () => {
    const flat = checkPragmatics('「我好像喜欢上他了，但我不确定。可能是他性格好，也可能是我看错了。」')
    expect(flat.some((i) => i.code === 'PRAG_HEDGE_SELF_ANALYSIS')).toBe(true)

    const stack = checkPragmatics('「我好像可能是有点喜欢他，大概是吧。」')
    expect(stack.some((i) => i.code === 'PRAG_HEDGE_STACK_NO_ACTION')).toBe(true)

    const good = checkPragmatics('「我好像可能是有点喜欢他。」她耳根红了，声音小得像蚊子哼。')
    expect(good.some((i) => i.code === 'PRAG_HEDGE_STACK_NO_ACTION')).toBe(false)

    const voice = checkPragmatics('她生来腼腆怕生，此刻却一拍桌子：「都闭嘴！听我的，一定要这么做！」')
    expect(voice.some((i) => i.code === 'PRAG_VOICE_MISMATCH')).toBe(true)
  })

  it('③ 回避/转移：只有回避词没有错位动作命中；有转移/沉默不报；反复回避命中 REPEAT', () => {
    const bare = checkPragmatics('「先不说这个了。」他把杯子放下。')
    expect(bare.some((i) => i.code === 'PRAG_AVOID_BARE')).toBe(true)

    const good = checkPragmatics('「以后再说吧。」她把茶盏往桌上一放，起身看向窗外。')
    expect(good.some((i) => i.code === 'PRAG_AVOID_BARE')).toBe(false)

    const repeat = checkPragmatics('「以后再说吧。」\n「别问了。」\n「懒得说，换个话题。」')
    expect(repeat.some((i) => i.code === 'PRAG_AVOID_REPEAT')).toBe(true)
  })

  it('④ 反语：缺语气铺垫命中 BARE；有冷笑铺垫不报；旁白说破命中 NARRATED', () => {
    const bare = checkPragmatics('「行啊，随便你。」他说完就走。')
    expect(bare.some((i) => i.code === 'PRAG_IRONY_BARE')).toBe(true)

    const good = checkPragmatics('他冷笑一声，语气发沉：「行啊，随便你。」')
    expect(good.some((i) => i.code === 'PRAG_IRONY_BARE')).toBe(false)

    const narrated = checkPragmatics('「行啊，你可真行。」他心里其实很不满。')
    expect(narrated.some((i) => i.code === 'PRAG_IRONY_NARRATED')).toBe(true)
  })

  it('⑤ 关系权力：敬称×冒犯命令冲突、敬语×俚俗混用；补冲突语境（冷笑/顶撞）不报', () => {
    const clash = checkPragmatics('「陛下，你给我滚出去！」')
    expect(clash.some((i) => i.code === 'PRAG_REGISTER_CLASH')).toBe(true)

    const cued = checkPragmatics('他豁出去了，冷笑着顶撞：「陛下，你给我滚出去！」')
    expect(cued.some((i) => i.code === 'PRAG_REGISTER_CLASH')).toBe(false)

    const mix = checkPragmatics('「请您少废话。」')
    expect(mix.some((i) => i.code === 'PRAG_REGISTER_MIX')).toBe(true)
  })

  it('⑥ 信息差：旁白说破「嘴上/心里」命中 NARRATED；整章对白无任何潜台词标记命中 SUBTEXT_NONE', () => {
    const narrated = checkPragmatics('「我没事。」他说完，心里却想着刚才那把刀。')
    expect(narrated.some((i) => i.code === 'PRAG_INFODIFF_NARRATED')).toBe(true)

    const plain = [
      '「早上好。」', '「城门开了。」', '「我们出发。」', '「水壶带了吗。」',
      '「带了。」', '「路往北走。」', '「知道了。」', '「天黑前回来。」'
    ].join('\n')
    expect(checkPragmatics(plain).some((i) => i.code === 'PRAG_SUBTEXT_NONE')).toBe(true)
  })
})

describe('番茄「注水套路」专项词表 checkFillerPatterns', () => {
  it('六类套路元数据齐全', () => {
    expect(FILLER_CATEGORIES.map((c) => c.code)).toEqual([
      'PAD_FILLER_DENSE', 'PAD_EMPTY_ACTION', 'PAD_REPEAT_PSYCH', 'PAD_TRANSITION', 'PAD_SCENERY_CLICHE', 'PAD_FAKE_CONFLICT'
    ])
  })

  it('注水词 / 无意义动作 / 重复心理 / 万能过渡 / 环境套话分别命中', () => {
    const filler = '说实话，事实上，换句话说，总而言之，综上所述，显而易见，不得不说。'.repeat(2)
    expect(checkFillerPatterns(filler).some((i) => i.code === 'PAD_FILLER_DENSE')).toBe(true)

    const action = '他深吸一口气，揉了揉太阳穴，点了点头，顿了顿，又叹了口气。'
    expect(checkFillerPatterns(action).some((i) => i.code === 'PAD_EMPTY_ACTION')).toBe(true)

    const psych = '他心里明白这件事。他心里明白这件事。他心中暗道不好。心里想。'
    expect(checkFillerPatterns(psych).some((i) => i.code === 'PAD_REPEAT_PSYCH')).toBe(true)

    const transition = '就在这时，门开了。紧接着，脚步声响起。随后，不知过了多久，灯灭了。'
    expect(checkFillerPatterns(transition).some((i) => i.code === 'PAD_TRANSITION')).toBe(true)

    const scenery = '月光如水，夜色如墨，微风拂过。'
    expect(checkFillerPatterns(scenery).some((i) => i.code === 'PAD_SCENERY_CLICHE')).toBe(true)

    expect(checkFillerPatterns('雨停之后，他收起伞，推门走了出去。')).toEqual([])
  })

  it('假冲突：同一指责在窗口内重复 ≥3 次命中 PAD_FAKE_CONFLICT', () => {
    const fake = '「你竟然敢骗我！」\n「你竟然敢骗我！」\n「你竟然敢骗我！」'
    expect(checkFillerPatterns(fake).some((i) => i.code === 'PAD_FAKE_CONFLICT')).toBe(true)
    const real = '「你竟然敢骗我！」他猛地拔刀，刀尖抵住对方喉咙，血珠渗了出来。'
    expect(checkFillerPatterns(real).some((i) => i.code === 'PAD_FAKE_CONFLICT')).toBe(false)
  })
})

describe('语用层/注水词接入质检与统一问题清单', () => {
  it('checkQuality 合并 PRAG_/PAD_ 条目', () => {
    const r = checkQuality('「妈最近身体有点不舒服，就是轻微感冒，不用担心。」他深吸一口气，揉了揉太阳穴，点了点头，叹了口气。')
    expect(r.issues.some((i) => i.code === 'PRAG_MITIGATE_EXPLAINED')).toBe(true)
    expect(r.issues.some((i) => i.code === 'PAD_EMPTY_ACTION')).toBe(true)
  })

  it('listConsistencyIssues：PRAG_ → 对话与潜台词；PAD_ 按套路类别联动对应技能', () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '语用与注水清单测试书').lastInsertRowid)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
    const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
    ins.run(novelId, volId, '第1章', '「妈最近身体有点不舒服，就是轻微感冒，不用担心。」')
    ins.run(novelId, volId, '第2章', '他深吸一口气，揉了揉太阳穴，点了点头，顿了顿，叹了口气。')
    const r = listConsistencyIssues(db, novelId)
    const prag = r.issues.find((i) => i.code === 'PRAG_MITIGATE_EXPLAINED')
    expect(prag).toBeTruthy()
    expect(prag?.skill).toBe('对话与潜台词')
    expect(prag?.chapter).toBe(1)
    const pad = r.issues.find((i) => i.code === 'PAD_EMPTY_ACTION')
    expect(pad).toBeTruthy()
    expect(pad?.skill).toBe('描写与去 AI 味')
    expect(pad?.chapter).toBe(2)
    db.close()
  })
})
