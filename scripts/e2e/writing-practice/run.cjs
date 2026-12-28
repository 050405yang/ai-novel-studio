'use strict'
// 隐藏加载仓库 out。传 --packaged 时改载本仓 release 下的 app.asar。
const fs = require('node:fs')
const { join } = require('node:path')
const { spawn } = require('node:child_process')
const { createRequire } = require('node:module')
const { options, digest, assertPairs, checkEvidence } = require('./contract.cjs')
const config = options(process.argv.slice(2))
const { root, packaged, entry, requireRetention } = config
const pkg = join(root, 'package.json')
const electron = createRequire(pkg)('electron')
const inputHash = digest(config)
const { WRITING_PRACTICES: cards } = require(join(root, 'client/src/workspace/writingPractice.ts'))
assertPairs(cards.map(c => c.stage + ' ' + c.genre))
const runs = join(root, 'release')
fs.mkdirSync(runs, { recursive: true })
const run = fs.mkdtempSync(join(runs, 'writing-practice-'))
const save = (name, value) => fs.writeFileSync(join(run, name), JSON.stringify(value, null, 2), 'utf8')
for (const name of ['runner', 'temp', 'data', 'home', 'roaming', 'local', 'session', 'crashes', 'logs']) fs.mkdirSync(join(run, name))
save('runner/package.json', { name: 'novel-studio-isolated-test', version: JSON.parse(fs.readFileSync(pkg, 'utf8')).version, main: 'index.cjs' })
fs.writeFileSync(join(run, 'runner/index.cjs'), 'require(' + JSON.stringify(join(__dirname, 'desktop.cjs')) + ')\n')
save('cards.json', cards)
const result = { code: 1, requireRetention, packaged, source: entry, inputHash, started: new Date().toISOString(), run }
save('evidence.json', result)
const env = {}
for (const name of ['SystemRoot','WINDIR','COMSPEC','PATH','PATHEXT','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS','OS','SystemDrive','LANG','TZ']) {
  if (process.env[name]) env[name] = process.env[name]
}
Object.assign(env, {
  HOME: join(run, 'home'), USERPROFILE: join(run, 'home'), APPDATA: join(run, 'roaming'), LOCALAPPDATA: join(run, 'local'),
  TEMP: join(run, 'temp'), TMP: join(run, 'temp'), TMPDIR: join(run, 'temp'), D186_ROOT: root, D186_RUN: run,
  D186_ENTRY: entry
})
console.log('[D186] ' + run)
const child = spawn(electron, [join(run, 'runner')], { cwd: run, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
let diagnostics = []
child.stderr.on('data', b => {
  for (const line of String(b).split(/\r?\n/)) {
    if (/^[\s]*(Error: Cannot find module|SyntaxError|ReferenceError|TypeError|at .*desktop\.cjs:)/.test(line)) diagnostics.push(line.trim().slice(0, 160))
  }
  diagnostics = diagnostics.slice(-10)
})
const timeout = setTimeout(() => { result.timeout = true; child.kill() }, 150000)
child.on('error', err => { result.launchError = err.message })
child.on('close', code => {
  clearTimeout(timeout)
  result.exitCode = code
  try {
    result.report = JSON.parse(fs.readFileSync(join(run, 'desktop.json'), 'utf8'))
    result.sameBuild = inputHash === digest(config)
    result.retained = checkEvidence(result).retained
    result.code = 0
  } catch (error) { result.error = error.message }
  if (result.code) result.diagnostics = diagnostics
  result.finished = new Date().toISOString()
  save('evidence.json', result)
  console.log(JSON.stringify({ code: result.code, packaged, retained: result.retained, sameBuild: result.sameBuild, error: result.report?.error || result.error, steps: result.report?.steps?.map(s => s.name), diagnostics: result.diagnostics }))
  process.exitCode = result.code
})
