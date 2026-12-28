'use strict'
// 离线验收脚本自检。不载入 Electron，不使用主仓配置或数据库。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } = require('node:fs')
const { resolve, join } = require('node:path')
const { steps, pairs, images, options, digest, checkEvidence } = require('./contract.cjs')
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000208', 'hex')
const check = data => checkEvidence(data, () => png)
const result = () => ({
  source: 'fixture', sameBuild: true, exitCode: 0, requireRetention: true,
  report: {
    entry: 'fixture', code: 0, consoleErrors: 0, blockedRequests: 0, chapterWrites: 0,
    steps: steps.map(name => ({ name, ok: true, ms: 1, result: {
      verified: pairs.map(pair => ({ pair })), pairs: [...pairs], retained: true, trusted: true,
      results: ['11', '01', '00', '10'].map(key => ({ key })), restored: true, sideBySide: true, escaped: true,
      unchanged: true, versionsUnchanged: true, chapters: 2, usage: 0, mockRequests: 0
    } })),
    screenshots: images.map(name => ({ name, attempts: 1, width: 1, height: 2 }))
  }
})

test('默认项目地址与绝对路径覆盖，拒绝仅探测模式', () => {
  assert.equal(options([]).root, resolve(__dirname, '../../..'))
  const root = resolve(__dirname, '测试 源码')
  const packaged = options(['--packaged', '--root=' + root, '--require-retention'])
  assert.equal(packaged.entry, join(root, 'release/win-unpacked/resources/app.asar/out/main/index.js'))
  assert.equal(packaged.requireRetention, true)
  assert.throws(() => options(['--probe']))
  assert.throws(() => options(['--root=./work']))
  assert.throws(() => options(['--root=' + root, '--root=' + root]))
})

test('包指纹按文件原字节计算', () => {
  const path = mkdtempSync(join(__dirname, 'contract-fixture-'))
  const bundle = join(path, 'sample.asar')
  try {
    writeFileSync(bundle, '临时字节')
    assert.equal(digest({ packaged: true, bundle }), createHash('sha256').update('临时字节').digest('hex'))
  } finally { unlinkSync(bundle); rmdirSync(path) }
})

test('完整报告可以通过', () => { assert.deepEqual(check(result()), { retained: true }) })

test('切章状态可以单独记录，严格模式下丢失选择必须失败', () => {
  const data = result()
  data.report.steps[11].result.retained = false
  assert.throws(() => check(data))
  data.requireRetention = false
  assert.deepEqual(check(data), { retained: false })
})

const failures = {
  '运行超时': d => { d.timeout = true },
  '换包': d => { d.sameBuild = false },
  '错误退出': d => { d.exitCode = 1 },
  '加载错误入口': d => { d.report.entry = 'wrong' },
  '漏步骤': d => { d.report.steps.pop() },
  '步骤失败': d => { d.report.steps[0].ok = false },
  '合成按键': d => { d.report.steps[5].result.trusted = false },
  '缺窄屏练习': d => { d.report.steps[8].result.pairs.pop() },
  '重复练习冒充全量': d => { d.report.steps[6].result.verified[0].pair = pairs[1] },
  '开关未恢复': d => { d.report.steps[7].result.restored = false },
  '遮住正文': d => { d.report.steps[12].result.sideBySide = false },
  '抽屉未关闭回焦': d => { d.report.steps[12].result.escaped = false },
  '原稿变更': d => { d.report.steps[14].result.unchanged = false },
  '版本变化': d => { d.report.steps[14].result.versionsUnchanged = false },
  '使用模型': d => { d.report.steps[14].result.usage = 1 },
  '请求模拟模型': d => { d.report.steps[14].result.mockRequests = 1 },
  '意外写章': d => { d.report.chapterWrites = 1 },
  '意外出网': d => { d.report.blockedRequests = 1 },
  '控制台异常': d => { d.report.consoleErrors = 1 },
  '漏截图': d => { d.report.screenshots.pop() },
  '截图尺寸错误': d => { d.report.screenshots[0].width = 0 }
}
for (const [name, mutate] of Object.entries(failures)) {
  test('拒绝 ' + name, () => { const d = result(); mutate(d); assert.throws(() => check(d)) })
}
