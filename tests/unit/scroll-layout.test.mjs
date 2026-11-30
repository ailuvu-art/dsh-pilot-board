/**
 * Layout test for the M1 scroll issue: in a short sidebar, the last task card's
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
async function measure(chrome, page, { probe = PROBE, width = 1200, height = 400, act = null } = {}) {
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
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    // Headless pages lack OS focus, so :focus styles never match without this.
    await call('Emulation.setFocusEmulationEnabled', { enabled: true })
    await wait(200)
    if (act !== null) await act(call)
    const result = await call('Runtime.evaluate', { expression: probe, returnByValue: true, awaitPromise: true, userGesture: true })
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

/** The real jump helper, lifted from client.js so the browser runs shipped code. */
const JUMP_SOURCE = read('client.js').match(/function jumpToColumn\(scroller, id\) \{[\s\S]*?\n    \}\n/)[0]

const COLUMNS = ['locked', 'ready', 'running', 'review', 'done']
/** The compact Kanban in the host's tab body at sidebar width (M9.3). */
const COMPACT_PAGE = `<!doctype html><meta charset="utf-8"><title>compact kanban</title>
<style>:root{--dsw-alias-border-selected:#6b7fd7}${HOST_CSS}${ROADMAP_CSS}</style>
<div class="sidebar"><div class="tabBody"><div class="rb-kb-sidebar" data-roadmap-board="">
<div class="rb-kb rb-kb-compact" tabindex="-1" data-roadmap-kanban="">
<header class="rb-kb-head"><div class="rb-kb-top"><h2 class="rb-kb-title">Demo roadmap</h2><span class="rb-grow"></span>
<div class="rb-kb-tools">${['Search tasks', 'Filters', 'Reload', 'Open full board'].map(name => `<button type="button" class="rb-btn rb-kb-tool${name === 'Open full board' ? ' rb-kb-full' : ''}" aria-label="${name}" title="${name}"><svg width="16" height="16"></svg></button>`).join('')}</div></div></header>
<div class="rb-kb-jumps">${COLUMNS.map(id => `<button type="button" class="rb-btn rb-kb-jump rb-kb-c-${id}" data-kanban-jump="${id}"><span>${id}</span><span class="rb-kb-count">2</span></button>`).join('')}</div>
<div class="rb-kb-board">${COLUMNS.map(id => `<section class="rb-kb-col rb-kb-c-${id}" tabindex="-1" data-kanban-column="${id}"><div class="rb-kb-colhead">${id}</div><div class="rb-kb-card">card</div></section>`).join('')}</div>
</div></div></div></div>`

const COMPACT_PROBE = `(async () => {
  ${JUMP_SOURCE}
  const board = document.querySelector('.rb-kb-board')
  const doc = document.scrollingElement
  const style = getComputedStyle(board)
  const chips = [...document.querySelectorAll('[data-kanban-jump]')].map(chip => chip.getBoundingClientRect())
  const tools = [...document.querySelectorAll('.rb-kb-tool')].map(button => button.getBoundingClientRect())
  jumpToColumn(board, 'review')
  await new Promise(done => setTimeout(done, 400))
  const review = document.querySelector('[data-kanban-column="review"]')
  const col = review.getBoundingClientRect()
  const outline = getComputedStyle(review).outlineStyle
  return JSON.stringify({
    pageOverflowX: doc.scrollWidth - doc.clientWidth,
    pageScrollX: scrollX,
    boardScrolls: board.scrollWidth > board.clientWidth,
    snap: style.scrollSnapType,
    columnWidth: col.width,
    boardScrollLeft: board.scrollLeft,
    reviewInView: col.left >= 0 && col.right <= innerWidth,
    focused: document.activeElement === review,
    outline,
    chipMinHeight: Math.min(...chips.map(rect => rect.height)),
    chipsInView: chips.every(rect => rect.right <= innerWidth),
    toolCount: tools.length,
    toolsInView: tools.every(rect => rect.left >= 0 && rect.right <= innerWidth),
    toolSize: tools.map(rect => [rect.width, rect.height]),
  })
})()`

test('compact Kanban at 380 px: local snap scroll, chip jump, no sideways page scroll', async (t) => {
  const chrome = findChrome()
  if (chrome === null) {
    t.skip('no Chromium build found; set RB_CHROME to run this layout test')
    return
  }
  const result = await measure(chrome, COMPACT_PAGE, { probe: COMPACT_PROBE, width: 380, height: 700 })
  assert.equal(result.pageOverflowX, 0, 'the page itself never scrolls sideways')
  assert.equal(result.pageScrollX, 0, 'jumping never moves the page')
  assert.equal(result.boardScrolls, true, 'the columns scroll inside the board')
  assert.match(result.snap, /x mandatory/, 'horizontal scroll snaps to columns')
  assert.equal(result.columnWidth, 300, 'columns keep 300 px at sidebar width')
  assert.ok(result.boardScrollLeft > 0, 'the jump scrolled the board')
  assert.equal(result.reviewInView, true, 'the jumped-to column is in view')
  assert.equal(result.focused, true, 'focus moves to the jumped-to column')
  assert.notEqual(result.outline, 'none', 'the focused column shows a visible outline')
  assert.ok(result.chipMinHeight >= 44, 'column chips are at least 44 px tall')
  assert.equal(result.chipsInView, true, 'chips wrap instead of overflowing')
  assert.equal(result.toolCount, 4, 'the icon toolbar: Search, Filter, Reload, Open full board')
  assert.equal(result.toolsInView, true, 'the toolbar fits the sidebar width')
  assert.deepEqual(result.toolSize, [[32, 32], [32, 32], [32, 32], [32, 32]], 'each tool is a 32 px square')
})

/** The full board with a task drawer open: the toolbar sits at the end of the header row. */
const tool = (name) => `<button type="button" class="rb-btn rb-kb-tool" aria-label="${name}"><svg width="16" height="16"></svg></button>`
const drawerPage = (reserve) => `<!doctype html><meta charset="utf-8"><title>full kanban with drawer</title>
<style>${HOST_CSS}${ROADMAP_CSS}.frame{height:600px;display:flex}</style>
<div class="frame"><div class="rb-kb${reserve ? ' rb-kb-draweropen' : ''}" tabindex="-1" data-roadmap-kanban="">
<header class="rb-kb-head"><div class="rb-kb-top"><h2 class="rb-kb-title">Demo roadmap</h2><span class="rb-grow"></span>
<div class="rb-kb-tools">${tool('Search tasks')}${tool('Filters')}${tool('Reload')}</div></div></header>
<div class="rb-kb-board"></div>
<aside class="rb-kb-drawer" data-kanban-drawer=""><div class="rb-kb-drawerhead">M2.1</div></aside>
</div></div>`

const DRAWER_PROBE = `(() => {
  const drawer = document.querySelector('.rb-kb-drawer').getBoundingClientRect()
  const tools = [...document.querySelectorAll('.rb-kb-tool')]
  const reachable = tools.map(button => {
    const rect = button.getBoundingClientRect()
    return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.closest('.rb-kb-tool') === button
  })
  return JSON.stringify({ drawerWidth: drawer.width, reachable, clear: tools.every(button => button.getBoundingClientRect().right <= drawer.left) })
})()`

test('full Kanban with a drawer open: the toolbar stays beside the drawer, not under it', async (t) => {
  const chrome = findChrome()
  if (chrome === null) {
    t.skip('no Chromium build found; set RB_CHROME to run this layout test')
    return
  }
  const covered = await measure(chrome, drawerPage(false), { probe: DRAWER_PROBE, width: 1200, height: 600 })
  assert.equal(covered.drawerWidth, 480)
  assert.deepEqual(covered.reachable, [false, false, false], 'without the reserve the drawer covers the toolbar')
  const reserved = await measure(chrome, drawerPage(true), { probe: DRAWER_PROBE, width: 1200, height: 600 })
  assert.equal(reserved.clear, true, 'every toolbar button ends left of the drawer')
  assert.deepEqual(reserved.reachable, [true, true, true], 'Search, Filter and Reload take clicks with the drawer open')
})

/** The real Filter focusout handler, lifted from client.js so the browser runs shipped code. */
const FILTER_BLUR_SOURCE = read('client.js').match(/const onFilterBlur = \(event\) => \{[\s\S]*?\n      \}\n/)[0]

/** The full board's root (tabindex -1, as rendered), its Filter button, an open popover with padding, and a card. */
const FILTER_PAGE = `<!doctype html><meta charset="utf-8"><title>filter popover focus</title>
<style>${HOST_CSS}${ROADMAP_CSS}.frame{height:600px;display:flex}</style>
<div class="frame"><div class="rb-kb" tabindex="-1" data-roadmap-kanban="">
<header class="rb-kb-head"><div class="rb-kb-top"><h2 class="rb-kb-title">Demo roadmap</h2><span class="rb-grow"></span>
<div class="rb-kb-tools"><button type="button" id="filter" class="rb-btn rb-kb-tool" aria-label="Filters"><svg width="16" height="16"></svg></button>
<div id="pop" class="rb-kb-pop" role="dialog" aria-label="Filters"><div class="rb-kb-chips" role="group">
<button type="button" id="chip" class="rb-kb-chip"><span class="rb-kb-swatch"></span><span>M1</span></button>
<button type="button" class="rb-kb-chip"><span class="rb-kb-swatch"></span><span>M2</span></button></div></div>
</div></div></header>
<div class="rb-kb-board"><section class="rb-kb-col"><button type="button" id="card" class="rb-kb-card">card</button></section></div>
</div></div>
<script>
  const popoverRef = { current: document.getElementById('pop') }
  const filterButtonRef = { current: document.getElementById('filter') }
  window.rbClosed = false
  const setFilterOpen = (open) => { if (!open) window.rbClosed = true }
  ${FILTER_BLUR_SOURCE}
  for (const node of [popoverRef.current, filterButtonRef.current]) node.addEventListener('focusout', onFilterBlur)
</script>`

/** Real mouse clicks through CDP, at a point the page names. */
const clickAt = async (call, expression) => {
  const result = await call('Runtime.evaluate', { expression, returnByValue: true })
  const [x, y] = JSON.parse(result.result.value)
  for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  await wait(50)
}
const centerOf = id => `JSON.stringify((r => [r.left + r.width / 2, r.top + r.height / 2])(document.getElementById('${id}').getBoundingClientRect()))`
const paddingOf = id => `JSON.stringify((r => [r.right - 3, r.bottom - 3])(document.getElementById('${id}').getBoundingClientRect()))`
const FILTER_PROBE = `JSON.stringify({ closed: window.rbClosed, active: document.activeElement.id || document.activeElement.className })`

test('full Kanban Filter popover: real clicks on its padding and on a chip keep it open; a click on a card closes it', async (t) => {
  const chrome = findChrome()
  if (chrome === null) {
    t.skip('no Chromium build found; set RB_CHROME to run this layout test')
    return
  }
  const inside = await measure(chrome, FILTER_PAGE, {
    probe: FILTER_PROBE, width: 1200, height: 600,
    act: async (call) => {
      await clickAt(call, centerOf('filter'))
      await clickAt(call, centerOf('chip'))
      await clickAt(call, paddingOf('pop'))
    },
  })
  assert.equal(inside.active, 'rb-kb', 'the padding click moved focus to the board root (the case under test)')
  assert.equal(inside.closed, false, 'clicks on a chip and on the popover padding keep it open')
  const outside = await measure(chrome, FILTER_PAGE, {
    probe: FILTER_PROBE, width: 1200, height: 600,
    act: async (call) => {
      await clickAt(call, centerOf('chip'))
      await clickAt(call, centerOf('card'))
    },
  })
  assert.equal(outside.active, 'card')
  assert.equal(outside.closed, true, 'focus moving to a card closes it')
})
