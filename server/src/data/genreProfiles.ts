// 战役四（D170）：15 个题材 profile（钩子/爽点/微兑现/节奏/豁免五组参数；自写配置，不复制参考仓库模板）
export interface GenreProfileSeed {
  genreKey: string
  label: string
  canonical: string
  aliases: string[]
  subtypes: Array<{ key: string; label: string; note: string }>
  hook: { types: string[]; strength: number; chapterEndRequired: boolean; transitionExempt: number }
  coolpoint: { modes: string[]; densityPer10: number; maxGap: number }
  micropayoff: { modes: string[]; everyChapters: number }
  pacing: { stallThreshold: number; threadGapMax: number; transitionMax: number }
  override: { allowExempt: boolean; debtMultiplier: number; repayWindow: number }
}

const mk = (
  key: string, label: string, aliases: string[], subtypes: string[],
  hooks: string[], cool: string[], micro: string[],
  hookStrength = 0.8, density = 3, maxGap = 3, stall = 2, threadGap = 4, transMax = 2
): GenreProfileSeed => ({
  genreKey: key, label, canonical: key, aliases,
  subtypes: subtypes.map((s, i) => ({ key: `${key}_sub_${i + 1}`, label: s, note: `${label}子类：${s}，在通用节奏参数上强化该子类核心看点。` })),
  hook: { types: hooks, strength: hookStrength, chapterEndRequired: true, transitionExempt: 1 },
  coolpoint: { modes: cool, densityPer10: density, maxGap },
  micropayoff: { modes: micro, everyChapters: 2 },
  pacing: { stallThreshold: stall, threadGapMax: threadGap, transitionMax: transMax },
  override: { allowExempt: true, debtMultiplier: 1.2, repayWindow: 6 }
})

export function buildGenreProfiles(): GenreProfileSeed[] {
  return [
    mk('urban', '都市', ['都市生活', '都市异能'], ['职场逆袭', '古玩鉴宝', '都市异能', '神豪日常'],
      ['身份揭示', '新威胁上门', '信息差反转'], ['打脸反转', '实力碾压', '身份震惊'], ['小成就', '资源到手']),
    mk('xuanhuan', '玄幻', ['东方玄幻', '异世大陆'], ['升级流', '废柴逆袭', '宗门争斗', '血脉觉醒'],
      ['强敌将至', '秘境开启', '突破异象'], ['越级碾压', '秘境得宝', '宗门震撼'], ['境界小突破', '丹药/功法']),
    mk('xianxia', '仙侠', ['修真', '古典仙侠'], ['凡人流', '剑修', '宗门流', '洪荒'],
      ['旧敌重现', '心魔暗生', '天道异象'], ['顿悟突破', '恩怨了结', '法宝现世'], ['闭关所得', '师长指点']),
    mk('scifi', '科幻', ['星际', '未来世界'], ['星际战争', '赛博朋克', '末世废土', '人工智能'],
      ['异常信号', '系统警告', '未知接触'], ['技术解密', '真相揭示', '绝地翻盘'], ['设备修复', '数据突破']),
    mk('mystery', '悬疑', ['推理', '惊悚'], ['本格推理', '社会派', '民俗悬疑', '无限流悬疑'],
      ['新线索推翻旧结论', '下一个目标预告', '视角错位'], ['反转揭晓', '真相逼近', '连环案归并'], ['线索落位', '嫌疑人排除']),
    mk('romance', '言情', ['现代言情', '古代言情'], ['甜宠', '虐恋', '先婚后爱', '破镜重圆'],
      ['意外靠近', '旧情再现', '误会将解'], ['心意揭晓', '误会解除', '当众偏爱'], ['心动瞬间', '一次解围']),
    mk('fantasy', '奇幻', ['西幻', '魔法'], ['剑与魔法', '学院流', '神祇体系', '冒险小队'],
      ['魔法异变', '预言碎片', '古堡来信'], ['法术突破', '神器认主', '学院扬名'], ['咒语成功', '小任务奖励']),
    mk('history', '历史', ['历史穿越', '架空历史'], ['权谋', '种田', '军事', '宫廷'],
      ['朝堂变局', '密信到手', '边关急报'], ['权谋反杀', '制度革新', '战场大捷'], ['一次谈判', '政令落地']),
    mk('game', '游戏', ['网游', '电竞'], ['虚拟网游', '电竞职业', '游戏异界', '副本攻略'],
      ['隐藏任务', '版本更新', '强敌挑战'], ['首杀成就', '装备毕业', '赛场翻盘'], ['任务奖励', '技能熟练度']),
    mk('apocalypse', '末世', ['丧尸', '灾变'], ['丧尸求生', '天灾囤货', '异能小队', '基地建设'],
      ['尸潮逼近', '资源告急', '基地异动'], ['绝境反杀', '物资到手', '基地升级'], ['物资清点', '安全屋加固']),
    mk('infinite', '无限流', ['无限恐怖', '规则怪谈'], ['副本闯关', '规则怪谈', '团队生存', '主神空间'],
      ['规则新增', '队友异常', '倒计时'], ['规则漏洞反用', '副本通关', '身份揭穿'], ['规则确认', '道具获取']),
    mk('cthulhu', '克苏鲁', ['怪谈', '诡秘'], ['调查员', '旧日支配', '神秘学', '小镇怪谈'],
      ['理智检定', '禁忌文本', '不可名状之兆'], ['真相一角', '仪式中止', '理智恢复'], ['线索拼合', '符文辨认']),
    mk('workplace', '职场', ['商战', '行业文'], ['商战', '医疗行业', '律政', '娱乐圈'],
      ['项目危机', '对手出招', '关键证据'], ['方案翻盘', '当众立威', '合作达成'], ['小项目过关', '人脉拓展']),
    mk('palace', '宫斗宅斗', ['宅斗', '宫廷'], ['后宫', '世家宅斗', '女强', '权谋'],
      ['圣意难测', '旧账翻出', '盟友动摇'], ['当众打脸', '位份晋升', '阴谋反噬'], ['一次试探', '赏赐到手']),
    mk('healing', '治愈日常', ['日常', '种田文'], ['美食', '经营', '乡村日常', '宠物'],
      ['日常小悬念', '旧人回访', '季节变化'], ['心愿达成', '小店走红', '关系和解'], ['一餐好饭', '一次帮忙'])
  ]
}
