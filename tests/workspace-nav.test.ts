// D161：侧栏资产折叠模型 + 书工作台步骤分组（AI 团队/拆书不占流程步数）
import { describe, expect, it } from 'vitest'
import { FREQUENT_ASSET_LABELS, filterAssetItems } from '../client/src/components/navModel'
import { STEPS, TOOL_TABS, STEP_GROUPS, groupOfTab, isKnownTab } from '../client/src/utils/workspaceSteps'

const ASSETS = [
  '写法引擎', '推进模式库', '世界样本库', '知识库', '提示词工作台', '拆书', '流派管理', '要素工坊',
  '热点库', '词料库', '工作台（设定/世界/角色）', '反 AI 规则', '基础角色库', '智能体库', '标题工坊'
].map((label, i) => ({ label, to: `/asset-${i}` }))

describe('侧栏资产组折叠（D161）', () => {
  it('默认折叠只露 3 个高频入口；展开后 15 个入口全部可达', () => {
    expect(FREQUENT_ASSET_LABELS.size).toBe(3)
    const collapsed = filterAssetItems(ASSETS, false, '/')
    expect(collapsed.map((x) => x.label)).toEqual(['写法引擎', '知识库', '工作台（设定/世界/角色）'])
    const expanded = filterAssetItems(ASSETS, true, '/')
    expect(expanded.length).toBe(15)
    expect(new Set(expanded.map((x) => x.label)).size).toBe(15)
  })

  it('当前位于隐藏入口时仍显示该项（不丢当前页导航）', () => {
    const onHotspots = filterAssetItems(ASSETS, false, '/asset-8')
    expect(onHotspots.some((x) => x.label === '热点库')).toBe(true)
    expect(onHotspots.length).toBe(4)
  })
})

describe('书工作台步骤收拢（D161）', () => {
  it('流程 10 步（D167 新增书核契约）分「写前 / 规划 / 质量」三组，AI 团队与拆书移出流程计步', () => {
    expect(STEPS.length).toBe(10)
    expect(STEPS.some((s) => s.key === 'agents' || s.key === 'analysis')).toBe(false)
    expect(TOOL_TABS.map((t) => t.key)).toEqual(['analysis', 'agents'])
    expect(STEP_GROUPS.map((g) => g.title)).toEqual(['写前', '规划', '质量'])
    const grouped = STEP_GROUPS.flatMap((g) => g.keys)
    expect(new Set(grouped).size).toBe(10)
    for (const s of STEPS) expect(grouped).toContain(s.key)
    expect(groupOfTab('volumes')).toBe('规划')
    expect(groupOfTab('health')).toBe('质量')
    expect(isKnownTab('analysis')).toBe(true)
    expect(isKnownTab('agents')).toBe(true)
    expect(isKnownTab('nope')).toBe(false)
  })
})
