// 中文写作数据的同分顺序沿用简体中文环境，避免更换系统语言后改变入选内容。
export const compareChinese = new Intl.Collator('zh-CN').compare
