/** 题材只为作者预选一张练习。慢热是可单独选择的叙事节奏。 */
export const PRACTICE_STAGES = ['构思', '写章', '修订'] as const
export const PRACTICE_GENRES = ['慢热', '悬疑', '言情', '现实', '幻想'] as const
export type PracticeStage = typeof PRACTICE_STAGES[number]
export type PracticeGenre = typeof PRACTICE_GENRES[number]

interface PracticeSource {
  platform: string
  title: string
  url: string
  byline: string
  role: string
  published: string
  verified: string
}

export interface WritingPractice {
  id: string
  stage: PracticeStage
  genre: PracticeGenre
  title: string
  action: string
  before: string
  after: string
  check: string
  skipWhen: string
  source: PracticeSource
}

const verified = '2026-12-26'
function fanqieGuide(title: string, slug: string): PracticeSource {
  return {
    platform: '番茄小说网', title, url: 'https://notice.fanqienovel.com/docs/9476/' + slug,
    byline: '番茄小说网', role: '平台指南', published: '未标注', verified
  }
}

// 来源只说明练习的启发。例句、动作、复查问题均为工作台原创。
const sources = {
  character: fanqieGuide('如何塑造人物', 'suzao'),
  romance: fanqieGuide('现言作品创作宝典', 'xianyan'),
  mystery: fanqieGuide('番茄课堂-悬疑', 'xuanyi'),
  clue: {
    platform: '番茄小说网', title: '拯救平淡剧情！五类钩子设置指南（上）',
    url: 'https://fanqienovel.com/writer/zone/article/7600383693126893593',
    byline: '弈青锋', role: '金番作家', published: '2026-09-11', verified
  },
  serial: {
    platform: '番茄小说网', title: '如何稳定剧情，让读者追更不停？',
    url: 'https://fanqienovel.com/writer/zone/article/7605818896267870270',
    byline: '糖糖六公子', role: '签约作家', published: '2026-02-21', verified
  },
  contrast: {
    platform: '阅文作家专区', title: '网文全武行第四期——期待感，就是故事场景和角色身份的不平衡',
    url: 'https://write.qq.com/portal/content/17976993101326301?feedType=2&lcid=14273726331923859',
    byline: '武行', role: '阅文编辑', published: '2020-09-11', verified
  },
  ability: {
    platform: '阅文作家专区', title: '子良评书第三期——如何设定金手指？',
    url: 'https://write.qq.com/portal/content/17284093304635301?feedType=2&lcid=14273726331923859',
    byline: '子良', role: '起点编辑', published: '2020-06-29', verified
  },
  opening: {
    platform: '阅文作家专区', title: '好的开篇的标准',
    url: 'https://write.qq.com/portal/content/20309461508080501?feedType=1&lcid=',
    byline: '阅文起点创作学堂', role: '平台专栏', published: '2021-06-12', verified
  },
  reread: {
    platform: '七猫中文网', title: '【写作提升专题】你离签约七猫以及月入十万，就差一个惊艳的开篇！',
    url: 'https://www.qimao.com/gonggao/6454c86987cbf964e059e892/',
    byline: '公子川', role: '七猫编辑', published: '2023-05-06', verified
  }
} satisfies Record<string, PracticeSource>

export const WRITING_PRACTICES: readonly WritingPractice[] = [
  {
    id: 'slow-premise', stage: '构思', genre: '慢热', title: '给寻常日子留一个例外',
    action: '想一件主角每天都做的事。今天只改其中一个动作，看看他在等谁。',
    before: '守桥的阿婆每天五点收摊。',
    after: '五点收摊，守桥的阿婆照例把凳子一把把摞上车。今天靠河的那把，她留在了桥头。',
    check: '读完，我会想知道谁会坐到那张凳子上吗？',
    skipWhen: '如果这段只为交代季节或风土，照常收摊也好。',
    source: sources.contrast
  },
  {
    id: 'mystery-premise', stage: '构思', genre: '悬疑', title: '给同一件物证两种解释',
    action: '挑一件能碰到的物品，试写两种来历，再想好后来凭什么排除其中一种。',
    before: '她在空屋里找到了可疑的钥匙。',
    after: '空屋里的钥匙系着车站寄存牌。是房客上周搬走时落下的，还是昨夜有人带进来的？',
    check: '如果这块牌子昨晚才第一次启用，哪一种猜想就说不通了？',
    skipWhen: '如果读者早已知道来人是谁，可以把疑问留给他的目的。',
    source: sources.mystery
  },
  {
    id: 'romance-premise', stage: '构思', genre: '言情', title: '找一件两人各有打算的事',
    action: '让两个人接手同一件小事，分别写下他们最想保住什么。',
    before: '分手三年后，两人因为修老屋重逢。',
    after: '分手三年，她请他修老屋，想赶在汛期前卖掉。他接了活，想保住院里那间还在上课的琴房。',
    check: '下一场谈修缮时，两人各有一句非说不可的话吗？',
    skipWhen: '重逢本身已经够动人时，可以让他们先安静相处。',
    source: sources.romance
  },
  {
    id: 'real-premise', stage: '构思', genre: '现实', title: '把两难放进工作惯例',
    action: '列一条主角熟悉的工作惯例，再安排一位令他难以照办的熟人。',
    before: '她当了站长，才知道人情难办。',
    after: '她当站长的头一天，得把连续迟到的车次贴到公示栏。头一行是父亲开的早班车。',
    check: '换掉这份职业，眼前的为难还会原样成立吗？',
    skipWhen: '写家庭生活时，一条家里沿用多年的规矩也够用。',
    source: sources.contrast
  },
  {
    id: 'fantasy-premise', stage: '构思', genre: '幻想', title: '让本领遇到舍不得的东西',
    action: '先写主角眼下要办的事，再想一种能帮上忙、却让他犹豫的本领。',
    before: '她能借风传信。',
    after: '她得在涨潮前通知弟弟撤船。风肯替她捎话，报酬是弟弟从此认不出她的声音。',
    check: '读者能说出她为什么想用、又为什么不敢用吗？',
    skipWhen: '故事的乐趣在自由探索时，可以先让本领带来惊喜。',
    source: sources.ability
  },
  {
    id: 'slow-scene', stage: '写章', genre: '慢热', title: '让等待落在手上',
    action: '挑一个能反复做的动作，写到第二次时，让手上的东西有点变化。',
    before: '她坐在站台上，等了好久。',
    after: '站台上，她把票根折成小船，拆开，又折。后来再一折，船底沿着折痕裂了个小口。',
    check: '拿掉“好久”，读者还能从动作里感到时间过去吗？',
    skipWhen: '若下一段需要马上跳到多年后，一句时间交代更利落。',
    source: sources.character
  },
  {
    id: 'mystery-scene', stage: '写章', genre: '悬疑', title: '让读者比人物多看一眼',
    action: '把一条事实留给读者，让人物按自己掌握的消息做个选择。',
    before: '他不知道眼前这封信有问题。',
    after: '“石坊巷八号。”他照着信给司机念了地址。车开远了，风吹翻长椅上的旧信封。上面也是石坊巷八号，旁边盖着退信章——原址拆迁。',
    check: '此刻他相信什么，读者又多知道了哪一件事？',
    skipWhen: '严格跟随单一人物视角时，可以让他也看见小字，只是理解错了。',
    source: sources.clue
  },
  {
    id: 'romance-scene', stage: '写章', genre: '言情', title: '写出一次被接住的试探',
    action: '让一人借手头的事试探，另一人用一个可以看见的动作回答。',
    before: '她想再见他。他也这么想。',
    after: '“这卷底片还剩两张，明天再拍？”他打开手机，在两人共享的日历上圈了明早六点。',
    check: '只读第二个人的动作，能猜到两人明天还有没有约吗？',
    skipWhen: '当场景的重点是终于敢开口，直接约他更合适。',
    source: sources.romance
  },
  {
    id: 'real-scene', stage: '写章', genre: '现实', title: '用一处行内细节写出关心',
    action: '想想角色天天碰的工具。让他用这件工具，替另一个人省一点难处。',
    before: '裁缝知道孩子家里不宽裕，想帮她一把。',
    after: '裁缝把校裤的折边多留了两寸。“明年长个儿，拆这一道线就行。”',
    check: '不用说他心善，读者能从哪一针看出他的用心？',
    skipWhen: '职业细节拿不准时，先用自己熟悉的生活动作。',
    source: sources.character
  },
  {
    id: 'fantasy-scene', stage: '写章', genre: '幻想', title: '让第一次使用改变下一步',
    action: '把能力说明换成一次现场试用，写到结果逼主角换个做法为止。',
    before: '他的墨能让地图上画的桥变成真的。',
    after: '他在图上添了一座桥。河上响起木板合拢的声音，追兵的马蹄也踏了上来。他赶紧拿袖口去擦未干的墨。',
    check: '用完这一次，他接下来要做的事变了吗？',
    skipWhen: '如果想写发现新世界的喜悦，可以只写第一次成功。',
    source: sources.serial
  },
  {
    id: 'slow-revision', stage: '修订', genre: '慢热', title: '试着停在解释之前',
    action: '重读开头，暂时遮住解释心情的那句，看前面的物件能否替你留住情绪。',
    before: '她照旧摆了两副碗筷，想起他已经走了，心里很空。',
    after: '她照旧摆了两副碗筷。收回一副时，筷子在空碗里轻轻磕了一下。',
    check: '这一声过后，我还需要作者告诉我她的心情吗？',
    skipWhen: '需要交代他为何缺席，或者想保留叙述者的直白口吻时，可以留下解释。',
    source: sources.reread
  },
  {
    id: 'mystery-revision', stage: '修订', genre: '悬疑', title: '从揭晓处倒找证据',
    action: '圈出揭晓真相所靠的物件。往前翻，给它安排一次看似平常的出场。',
    before: '直到结尾，大家才知道店里的钟拨快了七分钟。',
    after: '学徒看了眼挂钟，拎包就要去赶车。老板把粥碗推过去：“别急，墙上七点整，外头才六点五十三。”',
    check: '回读早先这句，读者能自己推翻原来的时间判断吗？',
    skipWhen: '开放式结尾可以保留几种解释，不必把它们收束成唯一答案。',
    source: sources.mystery
  },
  {
    id: 'romance-revision', stage: '修订', genre: '言情', title: '核对两人之间变了什么',
    action: '对照章首和章尾的同一件事，看看有没有一次主动让对方走近的举动。',
    before: '一起忙完搬家，两人的距离近了很多。',
    after: '早上她只许他把箱子放门口。傍晚他要走，她递来一串钥匙：“下回别在楼下等了。”',
    check: '读者能指出哪一刻，两人以后相处的方式变了吗？',
    skipWhen: '写关系停滞的苦闷时，保留同一句客套话也能让人难过。',
    source: sources.romance
  },
  {
    id: 'real-revision', stage: '修订', genre: '现实', title: '补上做决定前缺的一步',
    action: '重读角色改主意的地方。找一条他当时能知道的信息，把它放在决定之前。',
    before: '他本来要辞工，最后又留了下来。',
    after: '他把辞工信搁在桌上。妻子发来托班的缴费单，他看了眼截止日，把信折好，塞回了口袋。',
    check: '读者凭哪一件刚发生的事，理解他为什么改主意？',
    skipWhen: '若想让人物暂时瞒住动机，留下一个以后能解释的动作即可。',
    source: sources.reread
  },
  {
    id: 'fantasy-revision', stage: '修订', genre: '幻想', title: '把设定挪到读者用得上时',
    action: '圈出开头最费解的专名，试着先写它造成的变化，稍后再讲来历。',
    before: '此地自古施行验影律，入城时由照夜司按影子数查验路引。',
    after: '轮到她进城时，守卫拿灯照了照她脚下。“两个人影。另一个也得出示路引。”',
    check: '即便暂时叫不出律法的名字，读者知道守卫为什么不放她进城吗？',
    skipWhen: '若开头刻意模仿史书或法令，可以保留庄重的专名。',
    source: sources.opening
  }
]

const genreHints: readonly [PracticeGenre, RegExp][] = [
  ['慢热', /慢热|慢节奏|日常向|慢生活/],
  ['悬疑', /悬疑|推理|侦探|探案|刑侦|解谜|惊悚|灵异/],
  ['言情', /言情|现言|古言|爱情|恋爱|甜宠|婚恋|纯爱|重逢/],
  ['幻想', /幻想|奇幻|仙侠|玄幻|科幻|修真|修仙|魔法|异世|末世|穿越/],
  ['现实', /现实|写实|职场|乡土|生活流|都市生活|家庭伦理|^都市$/]
]

export function suggestPracticeGenre(genre?: string): PracticeGenre | undefined {
  const value = genre?.trim()
  if (!value) return undefined
  return genreHints.find(([, pattern]) => pattern.test(value))?.[0]
}

export function getWritingPractice(stage: PracticeStage, genre: PracticeGenre): WritingPractice {
  const practice = WRITING_PRACTICES.find((item) => item.stage === stage && item.genre === genre)
  if (!practice) throw new RangeError('没有找到对应阶段和题材的练习')
  return practice
}
