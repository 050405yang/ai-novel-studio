import { utilityProcess } from 'electron'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { getServerProcess } from './state'

export function validateRestoreCopy(source: string, output: string): Promise<void> {
  const worker = utilityProcess.fork(join(__dirname, 'server.js'), [], {
    env: { ...process.env as Record<string, string>, AI_NOVEL_RESTORE_SOURCE: source, AI_NOVEL_RESTORE_OUTPUT: output },
    serviceName: 'ai-novel-restore-validation', stdio: 'pipe'
  })
  // 消费输出但不向日志转发库内容或迁移错误。
  worker.stdout?.resume()
  worker.stderr?.resume()
  return new Promise((resolve, reject) => {
    let verified = false
    let settled = false
    let timedOut = false
    const timeoutError = new Error('备份校验超时，原数据未更改')
    const timer = setTimeout(() => {
      timedOut = true
      try { worker.kill() } catch { /* 进程已退出时忽略 */ }
      finish(timeoutError)
    }, 60_000)
    function finish(error?: Error, code?: number): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      worker.off('message', onMessage)
      worker.off('exit', onExit)
      worker.off('error', onError)
      if (error) reject(error)
      else if (code === 0 && verified) resolve()
      else reject(new Error('备份校验失败：数据库损坏、结构不兼容或版本过新，原数据未更改'))
    }
    function onMessage(message: { type?: string }): void { verified = message?.type === 'restore-validated' }
    function onExit(code: number): void { finish(timedOut ? timeoutError : undefined, code) }
    function onError(): void { finish(timedOut ? timeoutError : new Error('备份校验进程异常退出，原数据未更改')) }
    worker.on('message', onMessage)
    worker.once('exit', onExit)
    worker.on('error', onError)
  })
}

export function waitForServerReady(start: () => Electron.UtilityProcess, timeoutMs = 30_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = start()
    let settled = false
    let timedOut = false
    const timeoutError = new Error('恢复后服务启动超时')
    const timer = setTimeout(() => {
      timedOut = true
      try { server.kill() } catch { /* 进程已退出时忽略 */ }
      finish(timeoutError)
    }, timeoutMs)
    function finish(error?: Error): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      server.off('message', onMessage)
      server.off('exit', onExit)
      server.off('error', onError)
      if (error) reject(error)
      else resolve()
    }
    function onMessage(message: { type?: string; port?: number }): void {
      if (message?.type === 'ready' && typeof message.port === 'number') finish()
      else if (message?.type === 'error') finish(new Error('恢复后服务启动失败'))
    }
    function onExit(): void { finish(timedOut ? timeoutError : new Error('恢复后服务提前退出')) }
    function onError(): void { finish(timedOut ? timeoutError : new Error('恢复后服务启动失败')) }
    server.on('message', onMessage)
    server.once('exit', onExit)
    server.on('error', onError)
  })
}

export function activateRestoredServer(): Promise<void> {
  const server = getServerProcess()
  if (!server) return Promise.reject(new Error('恢复服务已退出；原库副本已保留，请重启应用'))
  return new Promise((resolve, reject) => {
    const id = randomUUID()
    let settled = false
    const timer = setTimeout(() => finish(new Error('恢复已提交，服务激活超时；请重启应用')), 10_000)
    function finish(error?: Error): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      server!.off('message', onMessage)
      server!.off('exit', onExit)
      server!.off('error', onError)
      if (error) reject(error)
      else resolve()
    }
    function onExit(): void { finish(new Error('恢复服务已退出，请重启应用')) }
    function onError(): void { finish(new Error('恢复服务进程异常，请重启应用')) }
    function onMessage(message: { type?: string; id?: string }): void {
      if (message?.type === 'activated' && message.id === id) finish()
    }
    server.on('message', onMessage)
    server.once('exit', onExit)
    server.on('error', onError)
    try { server.postMessage({ type: 'activate-restored', id }) }
    catch { finish(new Error('恢复已提交，请重启应用完成激活')) }
  })
}
