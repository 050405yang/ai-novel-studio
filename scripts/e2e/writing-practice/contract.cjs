'use strict'
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const { isAbsolute, join, relative, resolve } = require('node:path')

const stages = ['构思', '写章', '修订']
const genres = ['慢热', '悬疑', '言情', '现实', '幻想']
const pairs = stages.flatMap(stage => genres.map(genre => stage + ' ' + genre))
const steps = [
  '无模型配置进入书架', '本机模拟路由', '写入原创安静样章', '进入写作统计',
  '诊断接口四种组合与原始指标', '用键盘展开练习、访问来源和切换检查项',
  '阶段与题材共十五种练习', '界面切换冲突与能力检查后恢复', '窄窗口检查控件边界和来源',
  '新建另一章并记录版本', '侧栏进入正文与助手键盘操作', '练习和正文同时可用并往返切章',
  '窄窗口打开和关闭助手', '离开编辑器回到写作统计', '复读临时库与调用记录'
]
const images = [
  '01-statistics', '02-idea', '03-mystery', '04-revision',
  '05-switch-11', '05-switch-01', '05-switch-00', '05-switch-10', '05-restored-11',
  '06-narrow-card', '07-narrow-switch', '08-chapter', '09-chapter-two',
  '10-chapter-narrow', '11-return'
]

function options(args) {
  assert(args.every(a => a.startsWith('--root=') || ['--packaged', '--require-retention'].includes(a)), '未知参数')
  assert(args.filter(a => a.startsWith('--root=')).length <= 1, '只允许一个仓库')
  const root = args.find(a => a.startsWith('--root='))?.slice(7) ?? resolve(__dirname, '../../..')
  assert(isAbsolute(root), '请用 --root=绝对路径 指向源码仓库')
  const packaged = args.includes('--packaged')
  const bundle = join(root, 'release/win-unpacked/resources/app.asar')
  const entry = join(packaged ? bundle : root, 'out/main/index.js')
  return { root, packaged, bundle, entry, requireRetention: args.includes('--require-retention') }
}

function digest({ root, packaged, bundle, entry }) {
  const hash = createHash('sha256')
  if (packaged) return hash.update(fs.readFileSync(bundle)).digest('hex')
  const dir = join(root, 'out')
  const files = fs.readdirSync(dir, { recursive: true }).map(file => join(dir, file))
    .filter(file => fs.statSync(file).isFile()).sort()
  assert(files.includes(entry), '缺少 out/main/index.js')
  for (const file of files) hash.update(relative(root, file)).update('\0').update(fs.readFileSync(file)).update('\0')
  return hash.digest('hex')
}

function assertPairs(values) {
  assert.deepEqual([...values].sort(), [...pairs].sort(), '应恰好覆盖 3 阶段 × 5 方向')
}

function checkEvidence(result, readImage = name => fs.readFileSync(join(result.run, name + '.png'))) {
  const { report } = result
  assert(result.sameBuild && !result.launchError && !result.timeout && result.exitCode === 0, '启动、退出或构建指纹异常')
  assert(report?.code === 0 && report.entry === result.source && !report.error, '桌面验收未正常结束')
  assert.deepEqual(report.steps.map(s => s.name), steps)
  assert(report.steps.every(s => s.ok && s.result && Number.isFinite(s.ms)), '存在未完成步骤')
  const byName = Object.fromEntries(report.steps.map(s => [s.name, s.result]))
  assertPairs(byName['阶段与题材共十五种练习'].verified.map(item => item.pair))
  assertPairs(byName['窄窗口检查控件边界和来源'].pairs)
  const switches = byName['界面切换冲突与能力检查后恢复']
  assert.deepEqual(switches.results.map(r => r.key), ['11', '01', '00', '10'])
  assert.equal(switches.restored, true)
  const retention = byName['练习和正文同时可用并往返切章'].retained
  assert.equal(typeof retention, 'boolean')
  if (result.requireRetention) assert(retention, '切章后丢失练习选择')
  assert.equal(byName['用键盘展开练习、访问来源和切换检查项'].trusted, true)
  assert.equal(byName['窄窗口打开和关闭助手'].sideBySide, true)
  assert.equal(byName['窄窗口打开和关闭助手'].escaped, true)
  const last = byName['复读临时库与调用记录']
  assert(last.unchanged && last.chapters === 2 && last.versionsUnchanged, '未证明两章原稿和版本保持不变')
  for (const value of [last.usage, last.mockRequests, report.blockedRequests, report.consoleErrors, report.chapterWrites]) {
    assert.equal(value, 0, '出现模型请求、意外出网、控制台错误或正文写入')
  }
  assert.deepEqual(report.screenshots.map(s => s.name).sort(), [...images].sort())
  for (const image of report.screenshots) {
    const png = readImage(image.name)
    assert(image.attempts > 0 && image.width > 0 && image.height > 0, '空截图 ' + image.name)
    assert(png.length > 24 && png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      png.readUInt32BE(16) === image.width && png.readUInt32BE(20) === image.height, '截图丢失或尺寸不符 ' + image.name)
  }
  return { retained: retention }
}

module.exports = { stages, genres, steps, pairs, images, options, digest, assertPairs, checkEvidence }
