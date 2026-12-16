// Preserve the visible text independently of the caret and of each mode's line heights.
const blocks = ':is(h1,h2,h3,h4,h5,h6,p,li,tr,pre,hr,.visual)[data-line]'
const isHeading = (el) => /^H[1-6]$/.test(el.tagName)
function edge(scroller) {
  if (scroller.scrollTop < 1) return 'start'
  if (scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 2) return 'end'
}
function anchor(line, y, height, end = line) {
  // A tall wrapped line (or a rendered fence) may start well above the viewport.
  const fraction = Math.min(0.999, Math.max(0, -y / Math.max(1, height))) * (end - line + 1)
  return { line: line + Math.floor(fraction), fraction: fraction % 1, y: Math.max(0, y) }
}
export function fromReader(article) {
  const scroller = article.parentElement
  const at = edge(scroller)
  if (at === 'start') return { at, line: 1 }
  const top = scroller.getBoundingClientRect().top
  let first
  for (const el of article.querySelectorAll(blocks)) {
    if (el.hidden) continue
    const rect = el.getBoundingClientRect()
    if (!rect.height || rect.bottom <= top) continue
    const y = rect.top - top
    if (first && y > Math.min(100, scroller.clientHeight / 4)) break
    const item = anchor(+el.dataset.line, y, rect.height, +el.dataset.end)
    if (isHeading(el) && y >= 0) return { at, ...item }
    first ??= item
  }
  return first ? { at, ...first } : { at: 'end' }
}
export function fromEditor(view) {
  const scroller = view.scrollDOM,
    at = edge(scroller)
  if (at) return { at }
  const top = scroller.getBoundingClientRect().top - view.documentTop
  let first
  for (const block of view.viewportLineBlocks) {
    const y = block.top - top
    if (block.bottom <= top) continue
    if (first && y > Math.min(100, scroller.clientHeight / 4)) break
    const line = view.state.doc.lineAt(block.from)
    if (!line.text.trim()) continue
    const item = anchor(line.number, y, block.height, view.state.doc.lineAt(block.to).number)
    if (y >= 0 && /^ {0,3}#{1,6}\s/.test(line.text)) return item
    first ??= item
  }
  if (first) return first
  const block = view.lineBlockAtHeight(top)
  return anchor(view.state.doc.lineAt(block.from).number, block.top - top, block.height)
}
function readPosition(article, point) {
  let node
  for (const el of article.querySelectorAll(blocks)) {
    if (el.hidden) continue
    node = el
    if (+el.dataset.end >= point.line) break
  }
  if (!node) return 0
  const rect = node.getBoundingClientRect()
  const scroller = article.parentElement
  const fraction =
    Math.max(0, point.line - node.dataset.line + point.fraction) / (node.dataset.end - node.dataset.line + 1)
  return (
    scroller.scrollTop + rect.top - scroller.getBoundingClientRect().top + rect.height * fraction - point.y
  )
}
export function caretInReader(article, line) {
  const scroller = article.parentElement
  const y = readPosition(article, { line, fraction: 0, y: 0 }) - scroller.scrollTop
  return y >= -1 && y < scroller.clientHeight
}
function editorPosition(view, point) {
  const doc = view.state.doc
  const block = view.lineBlockAt(doc.line(point.line).from)
  const first = doc.lineAt(block.from).number
  const count = doc.lineAt(block.to).number - first + 1
  return (
    view.documentPadding.top +
    block.top +
    (block.height * (point.line - first + point.fraction)) / count -
    point.y
  )
}

// Images, diagrams and virtualized CodeMirror blocks acquire their final height after the mode change.
// Stop following as soon as the user navigates or edits, including while media is still decoding.
let cancel = () => {}
export function cancelRestore() {
  cancel()
}
export function restore(point, view, article) {
  cancel()
  const scroller = article ? article.parentElement : view.scrollDOM
  const doc = view.state.doc
  let expectedTop, measuredHeight
  const apply = () => {
    if (doc !== view.state.doc || !scroller.clientHeight) return cancel()
    const top =
      point.at === 'start'
        ? 0
        : point.at === 'end'
          ? scroller.scrollHeight
          : article
            ? readPosition(article, point)
            : editorPosition(view, point)
    if (Math.abs(top - scroller.scrollTop) > 0.5) scroller.scrollTop = top
    expectedTop = scroller.scrollTop
    measuredHeight = scroller.scrollHeight
  }
  const observer = new ResizeObserver(apply)
  const events = new AbortController()
  for (const name of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'beforeinput']) {
    window.addEventListener(name, cancelRestore, { signal: events.signal, capture: true, passive: true })
  }
  // Also respect scroll changes from assistive tools or scrollIntoView, without
  // mistaking a browser adjustment during reflow for manual navigation.
  scroller.addEventListener(
    'scroll',
    () => {
      if (scroller.scrollHeight === measuredHeight && Math.abs(scroller.scrollTop - expectedTop) > 1) cancel()
    },
    { signal: events.signal },
  )

  cancel = () => {
    observer.disconnect()
    events.abort()
    cancel = () => {}
  }
  if (article) observer.observe(article)
  else {
    // The virtualized editor also changes its height when scrolling; observing it
    // indefinitely would pull the viewport back on a subsequent scroll.
    const settle = () => {
      if (events.signal.aborted) return
      apply()
      for (const image of view.contentDOM.querySelectorAll('.live-picture')) observer.observe(image)
    }
    requestAnimationFrame(() => {
      settle()
      requestAnimationFrame(settle)
    })
  }
  apply()
}
