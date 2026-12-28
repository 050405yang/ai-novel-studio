/**
 * story/genreTemplates.ts —— 本地题材模板目录（clean-room 自研 schema；不复制上游模板原文）。
 *
 * 目的：在原有 6 个种子流派预设之外，补齐高频网文题材的结构化「写法维度 + 节拍/爽点/冲突/推进」
 * 模板，并支持复合题材（如「玄幻+悬疑」「末世+种田」）：主题材给出主节拍，次题材补充冲突/爽点/推进。
 * 全部为本地整理的类型写法要点（线索而非判决），供写前上下文与 /api/genres/templates 查询。
 */

export interface GenreTemplate {
  key: string
  label: string
  aliases: string[]
  /** 题材结构维度（本地 schema） */
  dimensions: {
    world: string
    power: string
    conflict: string
    payoff: string
    pacing: string
    character: string
    hook: string
  }
  propulsion: string[]
  payoffs: string[]
  conflicts: string[]
  beats: string[]
}

export interface ResolvedGenreTemplate {
  ok: true
  key: string
  label: string
  keys: string[]
  labels: string[]
  composite: boolean
  missing: string[]
  dimensions: GenreTemplate['dimensions']
  propulsion: string[]
  payoffs: string[]
  conflicts: string[]
  beats: string[]
}

function tpl(
  key: string,
  label: string,
  aliases: string[],
  dims: [string, string, string, string, string, string, string],
  propulsion: string[],
  payoffs: string[],
  conflicts: string[],
  beats: string[]
): GenreTemplate {
  return {
    key, label, aliases,
    dimensions: { world: dims[0], power: dims[1], conflict: dims[2], payoff: dims[3], pacing: dims[4], character: dims[5], hook: dims[6] },
    propulsion, payoffs, conflicts, beats
  }
}

export const GENRE_TEMPLATES: GenreTemplate[] = [
  tpl('xuanhuan', '玄幻', ['东方玄幻', '异世大陆'], [
    '等级森严的修炼/斗气世界，地图按势力与秘境分层', '境界阶梯清晰，越级罕见但主角有例外理由',
    '资源、机缘与势力恩怨驱动', '越级挑战、秘境得宝、宗门立威', '三章一小爽、十章一大高潮，突破与危机交替',
    '主角有明确执念与短板，反派有自身利益逻辑', '章尾用新威胁、新机缘或身份疑点断章'
  ], ['境界突破', '机缘争夺', '势力扩张'], ['越级碾压', '秘境得宝', '宗门震撼'], ['资源争夺', '宗门仇恨', '天道大劫'], [
    '黄金三章：绝境/低起点→觉醒或机缘→首次立威', '每卷换一张地图，但保留一条主线因果', '章尾钩子：强敌将至/遗迹开启'
  ]),
  tpl('xianxia', '仙侠', ['修真', '修仙'], [
    '宗门、散修、凡人界与上界并存的东方仙侠世界', '炼气→筑基→金丹→元婴的寿元与因果体系',
    '大道之争、师门恩怨、因果债', '悟道、渡劫、了结因果', '意境与冲突交替，长线伏笔多',
    '修士心态随寿元与失去而变化', '章尾用旧敌、心魔或天象异动收束'
  ], ['筑基炼气', '因果轮回', '大道领悟'], ['顿悟突破', '恩怨了结', '天道显化'], ['正邪之争', '师门恩怨', '红尘劫难'], [
    '黄金三章：身世悬念→入门/得法→首次劫难', '因果伏笔必须回收，不能只升级无情', '章尾钩子：旧敌重现/心魔暗生'
  ]),
  tpl('dushi', '都市', ['现代都市', '都市异能', '都市生活'], [
    '熟悉的现代城市，主角从普通处境切入', '财富/人脉/技能/异能等优势有代价与边界',
    '职场竞争、家族利益、身份落差', '打脸反转、身份揭示、事业跃迁', '信息差与日常感并重，冲突紧贴生活',
    '主角务实、目标可量化，配角有现实立场', '章尾抛出新的身份疑点、对手动作或生活变故'
  ], ['职场升级', '资产积累', '身份揭示'], ['打脸反转', '身份震惊', '实力碾压'], ['同行竞争', '家族争斗', '商业围猎'], [
    '黄金三章：现实困境→优势觉醒→首个反击', '避免无成本装逼，每次胜利都要带来新问题', '章尾钩子：新对手进场/旧身份暴露'
  ]),
  tpl('xuanyi', '悬疑', ['悬疑推理', '推理', '刑侦'], [
    '封闭或半封闭空间/案件链条，信息逐步释放', '无超自然或规则明确的超自然，线索公平',
    '真相被遮蔽，嫌疑人各有动机与秘密', '线索并置后的反转、推理落点', '先给异样再给解释，张弛靠信息差',
    '调查者与关键证人各有盲点，不能全知', '章尾用新线索推翻旧结论或抛出新的受害者'
  ], ['线索收集', '嫌疑人筛除', '案件串联'], ['反转揭晓', '真相大白', '连环案归并'], ['凶手对抗', '伪证误导', '时间压力'], [
    '黄金三章：命案/异样开场→第一线索→嫌疑人登场', '所有破局线索必须在揭晓前露面', '章尾钩子：新线索出现/下一个目标预告'
  ]),
  tpl('kehuan', '科幻', ['科幻末世', '星际', '赛博'], [
    '技术设定自洽，社会结构随技术变化', '科技/系统有明确代价与限制，不能万能',
    '人与技术、文明冲突、生存资源', '技术震撼、未知揭示、绝境翻盘', '设定通过行动与故障展示，不用大段讲解',
    '角色代表不同技术立场，选择有代价', '章尾用系统警告、异常读数或未知信号断章'
  ], ['技术解密', '文明接触', '危机升级'], ['技术震撼', '真相揭示', '绝地翻盘'], ['人与系统', '星际战争', '资源枯竭'], [
    '黄金三章：异常事件→线索浮现→危机确认', '先写后果再解释原理', '章尾钩子：更大的异常/系统警报'
  ]),
  tpl('moshi', '末世', ['末日', '丧尸', '废土'], [
    '秩序崩坏后的废土/安全区格局', '物资、异能或感染规则稳定不飘', '生存资源与人性底线冲突',
    '囤货、清理威胁、建立据点', '危机密度高但需要喘息段描写关系和资源盘点', '角色价值观在生存压力下暴露',
    '章尾用新威胁、资源告急或陌生人到来断章'
  ], ['据点建设', '物资囤积', '异能升级'], ['建立据点', '清算仇敌', '庇护成功'], ['资源枯竭', '感染者潮', '势力吞并'], [
    '黄金三章：灾难降临→获得生存优势→首战立身', '资源数字要服务压力，不是流水账', '章尾钩子：尸潮/新势力/补给告急'
  ]),
  tpl('lishi', '历史', ['历史穿越', '架空历史', '古代'], [
    '真实或架空王朝的政治、礼法、经济结构', '知识优势有限制，受时代与身份约束', '朝堂权力、家族荣辱、边患',
    '权谋破局、身份晋升、家国成就', '权谋慢推与军事/民生小高潮交替', '角色按古代身份思考，不用现代口号',
    '章尾用圣旨、密报、兵变或身份危机断章'
  ], ['权谋布局', '身份晋升', '制度改革'], ['朝堂折服', '冤案昭雪', '家国大义'], ['党争倾轧', '边患战事', '礼法掣肘'], [
    '黄金三章：穿越/落难身份处境→第一次小胜→卷入更大局', '计策要留破绽给后文，不能开天眼', '章尾钩子：暗线暴露/战报传来'
  ]),
  tpl('youxi', '游戏竞技', ['网游', '电竞', '游戏'], [
    '游戏/赛事规则清楚，赛场与日常双线', '职业水平与团队配合可量化', '竞争名额、战队矛盾、强敌压境',
    '极限操作、翻盘夺冠、实力认证', '比赛节奏快，赛间用训练/关系线缓冲', '队友与对手都有职业信念，不降智',
    '章尾用关键局开场、赛点或对手宣言断章'
  ], ['技术提升', '团队磨合', '赛事晋级'], ['极限翻盘', '夺冠封神', '战术碾压'], ['强队封锁', '队内矛盾', '赛制压力'], [
    '黄金三章：天赋/困境展示→队伍契机→首场高光', '每场关键比赛要有战术变化与代价', '章尾钩子：决赛对阵/新版本冲击'
  ]),
  tpl('wuxian', '无限流', ['副本流', '无限恐怖'], [
    '主神/系统副本结构，规则与奖励可预期', '积分、道具、血统等成长有价格', '副本死亡压力与队内信任',
    '破关、评分、兑换稀有资源', '副本内高压、副本间休整，张弛分明', '队友各有隐藏底牌，利益与信任拉扯',
    '章尾用规则更新、隐藏 Boss 或副本入口断章'
  ], ['副本通关', '资源兑换', '规则破解'], ['极限通关', '稀有兑换', '真相揭露'], ['副本难度', '队内背叛', '主神规则'], [
    '黄金三章：进入副本→规则示警→首个小危机', '规则必须在用它破局前交代清楚', '章尾钩子：新规则/隐藏路线/下一副本'
  ]),
  tpl('zhongtian', '种田', ['种田文', '基建', '经营'], [
    '可经营的村庄/领地/店铺，资源与季节周期清晰', '建设与产出按时间累积，不一步登天',
    '外部掠夺与内部管理', '建设完成、丰收、民心归附', '日常经营与小冲突轮换，慢节奏但不空转',
    '配角随生活改善改变关系', '章尾用新订单、天灾或邻村来使断章'
  ], ['经营建设', '资源积累', '人气聚集'], ['丰收翻身', '建设落成', '民心归附'], ['天灾虫害', '豪强觊觎', '管理矛盾'], [
    '黄金三章：艰难家底→得到第一项资源/技术→做出小改善', '每次经营决策要有成本与回报', '章尾钩子：新来客/灾情前兆/订单'
  ]),
  tpl('yanqing', '言情', ['现代言情', '青春', '感情'], [
    '现代或架空背景，关系推进占主线', '情感需求与个人成长彼此影响', '误会、家庭阻力、现实差距',
    '心意确认、误会解除、并肩成长', '情绪张弛细腻，冲突后给关系变化', '双方独立有事业线，不围着对方转',
    '章尾用关系转折、未说出口的话或行动反差断章'
  ], ['误会发酵', '身份交错', '感情升温'], ['心意揭晓', '误会解除', '破镜重圆'], ['家庭阻力', '竞争者介入', '事业爱情两难'], [
    '黄金三章：相遇冲突→心动瞬间→阻碍浮现', '关系进展要通过选择而不是旁白宣布', '章尾钩子：意外接触/旧情信号/新人物'
  ]),
  tpl('gongdou', '宫斗宅斗', ['宫斗', '宅斗', '古言'], [
    '高门后院或宫墙内的等级与礼法', '信息、宠爱与子嗣/资源构成筹码', '嫡庶、派系、恩宠与利害',
    '揭穿算计、站稳脚跟、反制对手', '日常周旋与关键局交替，心理博弈密', '角色按身份与利益行动，不无缘由作恶',
    '章尾用赏赐、流言、验身或新人物入府断章'
  ], ['宅院立足', '情报周旋', '位分晋升'], ['打脸立威', '真相揭露', '位分提升'], ['嫡庶倾轧', '派系陷害', '礼法束缚'], [
    '黄金三章：处境危机→把握细节→首次反制', '每次计谋要留证据与后患', '章尾钩子：新人物入局/旧案重提'
  ])
]

const ALIAS_INDEX = new Map<string, GenreTemplate>()
for (const tplItem of GENRE_TEMPLATES) {
  ALIAS_INDEX.set(tplItem.label, tplItem)
  ALIAS_INDEX.set(tplItem.key.toLowerCase(), tplItem)
  for (const a of tplItem.aliases) ALIAS_INDEX.set(a, tplItem)
}

export function listGenreTemplates(): GenreTemplate[] {
  return GENRE_TEMPLATES
}

function dedupeJoin(lists: string[][], limit = 8): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const list of lists) {
    for (const item of list) {
      const s = String(item ?? '').trim()
      if (!s || seen.has(s)) continue
      seen.add(s)
      out.push(s)
      if (out.length >= limit) return out
    }
  }
  return out
}

/** 解析题材文本（支持「玄幻+悬疑」「玄幻／仙侠」「末世、种田」等复合写法）；未命中返回 null。 */
export function resolveGenreTemplate(text: unknown): ResolvedGenreTemplate | null {
  const raw = String(text ?? '').trim()
  if (!raw) return null
  const parts = raw.split(/[+＋／、,，&＆|｜/]|\s+和\s+|\s+/).map((s) => s.trim()).filter(Boolean)
  const picked: GenreTemplate[] = []
  const missing: string[] = []
  const seen = new Set<string>()
  for (const part of parts.slice(0, 4)) {
    let found: GenreTemplate | undefined = ALIAS_INDEX.get(part)
    if (!found) {
      // 文本包含别名（如「都市异能爽文」）时取最长匹配，避免误配短词
      const candidates = [...ALIAS_INDEX.entries()].filter(([k]) => k.length >= 2 && part.includes(k))
      candidates.sort((a, b) => b[0].length - a[0].length)
      found = candidates[0]?.[1]
    }
    if (!found) {
      missing.push(part)
      continue
    }
    if (seen.has(found.key)) continue
    seen.add(found.key)
    picked.push(found)
  }
  if (picked.length === 0) return null
  const primary = picked[0]
  const secondaries = picked.slice(1)
  const composite = picked.length > 1
  return {
    ok: true,
    key: picked.map((p) => p.key).join('+'),
    label: picked.map((p) => p.label).join('+'),
    keys: picked.map((p) => p.key),
    labels: picked.map((p) => p.label),
    composite,
    missing,
    dimensions: {
      world: primary.dimensions.world,
      power: primary.dimensions.power,
      conflict: [primary.dimensions.conflict, ...secondaries.map((s) => s.dimensions.conflict)].join('；'),
      payoff: [primary.dimensions.payoff, ...secondaries.map((s) => s.dimensions.payoff)].join('；'),
      pacing: primary.dimensions.pacing,
      character: primary.dimensions.character,
      hook: primary.dimensions.hook
    },
    propulsion: dedupeJoin([primary.propulsion, ...secondaries.map((s) => s.propulsion)]),
    payoffs: dedupeJoin([primary.payoffs, ...secondaries.map((s) => s.payoffs)]),
    conflicts: dedupeJoin([primary.conflicts, ...secondaries.map((s) => s.conflicts)]),
    beats: dedupeJoin([primary.beats, ...secondaries.map((s) => s.beats.slice(0, 1).map((b) => `【次题材·${s.label}】${b}`))], composite ? 5 : 6)
  }
}
