'use strict'
const assert = require('node:assert/strict')

const keys = {
  Enter: ['Enter', 'Enter', 13, 0, '\r'], Space: [' ', 'Space', 32, 0, ' '],
  Tab: ['Tab', 'Tab', 9], 'Shift+Tab': ['Tab', 'Tab', 9, 8],
  ArrowLeft: ['ArrowLeft', 'ArrowLeft', 37], ArrowRight: ['ArrowRight', 'ArrowRight', 39],
  Escape: ['Escape', 'Escape', 27], 'Ctrl+K': ['k', 'KeyK', 75, 2]
}

module.exports = async function keyboard({ wc, js, wait }) {
  const driver = wc.debugger
  driver.attach('1.3')
  await driver.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  await js(() => {
    window.d186Keys = []
    document.addEventListener('keydown', event => {
      window.d186Keys.push({ trusted: event.isTrusted, code: event.code, ctrl: event.ctrlKey, shift: event.shiftKey })
    }, true)
  })

  async function key(name) {
    const [key, code, virtual, modifiers = 0, text] = keys[name]
    const prior = await js(() => window.d186Keys.length)
    const params = { key, code, windowsVirtualKeyCode: virtual, nativeVirtualKeyCode: virtual, modifiers }
    await driver.sendCommand('Input.dispatchKeyEvent', { ...params, type: text ? 'keyDown' : 'rawKeyDown', ...(text ? { text } : {}) })
    await driver.sendCommand('Input.dispatchKeyEvent', { ...params, type: 'keyUp' })
    const actual = await wait('键盘 ' + name, () => js(i => window.d186Keys[i], prior), 3000)
    assert.deepEqual(actual, { trusted: true, code, ctrl: modifiers === 2, shift: modifiers === 8 })
  }

  // 允许程序定位一个起点；检验键盘路径的相邻控件必须靠 Tab 等实际按键到达。
  async function reach(selector, label = '', focus = false) {
    return wait('可操作 ' + (label || selector), () => js((selector, label, focus) => {
      const el = [...document.querySelectorAll(selector)].find(node =>
        node.offsetWidth && !node.disabled && (!label || node.textContent.includes(label)))
      if (!el) return false
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      const reachable = [...el.getClientRects()].some(rect =>
        el.contains(document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2)))
      if (!reachable) return false
      if (focus) el.focus({ preventScroll: true })
      return !focus || el === document.activeElement
    }, selector, label, focus), 4500)
  }

  async function activate(selector, label, press = 'Enter') {
    await reach(selector, label, true)
    await key(press)
  }

  async function focused(id, direction = 'Tab', selector = '[data-testid="' + id + '"]') {
    await key(direction)
    await wait(direction + ' → ' + id, () => js(selector => document.activeElement?.matches(selector), selector), 3000)
    await reach(selector)
  }

  async function palette() {
    await key('Ctrl+K')
    await wait('命令面板获得焦点', () => js(() => document.activeElement?.matches('.command-overlay .command-input')))
    await key('Escape')
    await wait('命令面板关闭', () => js(() => !document.querySelector('.command-overlay')))
  }

  return { key, reach, activate, focused, palette }
}
