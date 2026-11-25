/**
 * Layout test for the P1 scroll issue: in a short sidebar, the last plan card's
 * review controls must be reachable by scrolling the Roadmap tab.
 *
 * The client unit tests assert that `.rb-root` carries the three declarations.
 * They cannot see whether the host's tab body lets those declarations take
 * effect, so this test runs the real Roadmap CSS inside the host's
 * height-constrained column and asks a browser where Approve lands.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const read = (path) => readFileSync(resolve(root, path), 'utf8')

/** Playwright's cached Chromium builds, newest first; `RB_CHROME` overrides. */
function findChrome() {
  if (process.env.RB_CHROME !== undefined) return existsSync(process.env.RB_CHROME) ? process.env.RB_CHROME : null
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), 'Library/Caches/ms-playwright')
  if (!existsSync(cache)) return null
  const builds = readdirSync(cache).filter(name => /^chromium(_headless_shell)?-\d+$/.test(name)).sort().reverse()
  for (const build of builds) {
    for (const [dir, binary] of [['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'], ['chrome-mac-arm64', 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing']]) {
      const candidate = join(cache, build, dir, binary)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

/** The host sidebar's tab body, as SidebarRight.module.css renders it. */
const HOST_CSS = `
html,body{margin:0;height:100%}
.sidebar{display:flex;flex-direction:column;height:100vh}
.tabBody{display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;overflow:hidden}`

const ROADMAP_CSS = read('client.js').match(/\/\* ── styles[\s\S]*?const CSS = `([\s\S]*?)`\n/)[1]

/** A Roadmap root that overflows the 400 px viewport: twelve cards, the last with review controls. */
const PAGE = `<!doctype html><meta charset="utf-8"><title>roadmap layout</title>
<style>${HOST_CSS}${ROADMAP_CSS}</style>
<div class="sidebar"><div class="tabBody"><div class="rb-root" data-roadmap-board="">
${Array.from({ length: 12 }, (_, index) => `<div class="rb-card"><p class="rb-caption">card ${index + 1}</p></div>`).join('\n')}
<div class="rb-card"><div class="rb-review"><h4 class="rb-section-title">Review</h4>
<div class="rb-row"><button type="button" id="approve" class="rb-btn rb-btn-primary">Approve</button></div>
<div class="rb-row"><label class="rb-label">Feedback<textarea class="rb-input" rows="3"></textarea></label></div>
</div></div>
</div></div></div>`

/** Ask the page, at 1200×400, whether Approve can be scrolled into the viewport. */
const PROBE = `(() => {
  const root = document.querySelector('.rb-root')
  root.scrollTop = root.scrollHeight
  const button = document.getElementById('approve')
  button.focus({ preventScroll: true })
  const rect = button.getBoundingClientRect()
  return JSON.stringify({
    scrollTop: root.scrollTop,
    visible: rect.top >= 0 && rect.bottom <= innerHeight,
    focused: document.activeElement === button,
  })
})()`

const wait = (ms) => new Promise(done => setTimeout(done, ms))

/** Launch Chromium with a fresh profile, open one page and read the Probe. */
async function measure(chrome, page) {
  const profile = mkdtempSync(join(tmpdir(), 'rb-layout-'))
  const pageFile = join(profile, 'page.html')
  writeFileSync(pageFile, page)
  const port = 9400 + process.pid % 100
  const child = spawn(chrome, ['--headless', '--no-first-run', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' })
  let socket = null
  try {
    let target = null
    for (let attempt = 0; attempt < 100 && target === null; attempt++) {
      try {
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
        target = targets.find(entry => entry.type === 'page') ?? null
      } catch {}
      if (target === null) await wait(100)
    }
    if (target === null) throw new Error('Chromium did not expose a page target')
    socket = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise(done => socket.addEventListener('open', done, { once: true }))

    const replies = new Map()
    const failures = new Map()
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data)
      if (message.id === undefined) return
      if (message.error !== undefined) {
        failures.get(message.id)?.(new Error(message.error.message))
        replies.delete(message.id)
        return
      }
      replies.get(message.id)?.(message.result)
      replies.delete(message.id)
    })
    let nextId = 0
    const call = (method, params = {}) => new Promise((done, fail) => {
      nextId += 1
      const id = nextId
      replies.set(id, done)
      failures.set(id, fail)
      socket.send(JSON.stringify({ id, method, params }))
    })

    await call('Page.navigate', { url: `file://${pageFile}` })
    await wait(1000)
    await call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 400, deviceScaleFactor: 1, mobile: false })
    await wait(200)
    const result = await call('Runtime.evaluate', { expression: PROBE, returnByValue: true, userGesture: true })
    assert.equal(result.exceptionDetails, undefined, result.exceptionDetails?.text)
    return JSON.parse(result.result.value)
  } finally {
    socket?.close()
    child.kill()
    await wait(100)
    rmSync(profile, { recursive: true, force: true })
  }
}

test('Approve on the last card can be scrolled into a short sidebar', async (t) => {
  const chrome = findChrome()
  if (chrome === null) {
    t.skip('no Chromium build found; set RB_CHROME to run this layout test')
    return
  }

  const clipped = await measure(chrome, PAGE.replace('flex:1 1 auto;min-height:0;overflow-y:auto;', ''))
  assert.equal(clipped.scrollTop, 0, 'without the fix the root must not scroll')
  assert.equal(clipped.visible, false, 'without the fix Approve is clipped below the sidebar')

  const fixed = await measure(chrome, PAGE)
  assert.ok(fixed.scrollTop > 0, 'the root must scroll to reach the last card')
  assert.equal(fixed.visible, true, 'Approve must be visible after scrolling')
  assert.equal(fixed.focused, true, 'Approve must be focusable')
})
