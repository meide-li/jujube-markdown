import { codeLanguage, codeColors, colorPreview } from './syntax.js'
import { fromEditor, fromReader, caretInReader, restore, cancelRestore } from './position.js'
import { initMedia } from './media.js'
import { initDraft } from './draft.js'
import { GFM } from '@lezer/markdown'
import { liveExtension, codeBlocks } from './live.js'
import { parseTable, editTable } from './table.js'
import MarkdownIt from 'markdown-it'
import cjkFriendly from 'markdown-it-cjk-friendly'
import DOMPurify from 'dompurify'
import { EditorView, keymap } from '@codemirror/view'
import { EditorState, Transaction, Compartment, ChangeSet } from '@codemirror/state'
import { history, historyKeymap, defaultKeymap, undo, redo } from '@codemirror/commands'
import { syntaxTree, syntaxHighlighting, HighlightStyle } from '@codemirror/language'
import { markdown } from '@codemirror/lang-markdown'
import { tags } from '@lezer/highlight'
import { App } from '@modelcontextprotocol/ext-apps'
import { OpenAIExtensions } from '@openai/mcp-extensions/app'

const $ = (id) => document.getElementById(id)
const article = document.querySelector('article')
const md = new MarkdownIt({ html: false, linkify: false }).use(cjkFriendly)
// Permit only exact underline delimiters, leaving arbitrary HTML escaped.
md.inline.ruler.before('html_inline', 'underline', (state, silent) => {
  if (state.src[state.pos] !== '<') return false
  const match = /^<u>([^<>\n]+)<\/u>/.exec(state.src.slice(state.pos))
  if (!match) return false
  if (!silent) {
    state.push('u_open', 'u', 1)
    state.push('text', '', 0).content = match[1]
    state.push('u_close', 'u', -1)
  }
  state.pos += match[0].length
  return true
})
const app = new App({ name: 'jujube-md', version: '2.3.2' }, {}, { autoResize: false })
const ext = new OpenAIExtensions(app)
const media = initMedia(app, md)
let fileName = 'Markdown'
const refreshNotes = initDraft({
  app,
  ext,
  dismiss,
  context: () => ({
    view,
    article,
    mode,
    locate,
    name: fileName,
    reading: reading(),
    dirty: dirty(),
    conflict,
  }),
})
const modeConfig = new Compartment()
let mode = 'read',
  cell = null,
  toolbarPinned = false
const live = liveExtension(makeTable, openCell, (raw) => {
  const box = document.createElement('div')
  box.className = 'live-picture'
  box.contentEditable = 'false'
  box.innerHTML = DOMPurify.sanitize(md.renderInline(raw), { ALLOWED_TAGS: ['span'] })
  media.render(box)
  return box
})
let view,
  uri,
  etag,
  base,
  writable = false,
  saving = false,
  conflict = false,
  seq = 0
let bom = '',
  eol = '\n',
  refreshPending = false
const reading = () => $('editor').hidden
const dirty = () => view && (!base.eq(view.state.doc) || (cell && $('value').value !== cell.original))
function status(message = '', warning = false) {
  $('save').disabled = !writable || !dirty() || saving || conflict
  $('more').disabled = !view
  $('live').disabled = $('bold').disabled = $('edit').disabled = !writable
  refreshNotes()
  $('save').classList.toggle('pending', !!dirty())
  $('save').title = dirty() ? '有未保存的更改 (⌘S)' : '保存 (⌘S)'
  $('status').classList.toggle('warn', warning || conflict)
  $('status').textContent = conflict
    ? '文件已在外部更改，草稿未覆盖原文'
    : message || (saving ? '保存中…' : !writable ? '只读' : '')
}
function makeTable(raw) {
  const box = document.createElement('div')
  box.innerHTML = DOMPurify.sanitize(md.render(raw))
  decorateTables(box)
  return box.querySelector('.grid') || document.createTextNode(raw)
}
function render() {
  const env = {},
    tokens = md.parse(view.state.doc.toString(), env)
  for (const t of tokens) {
    if (t.map && (t.nesting === 1 || ['code_block', 'fence', 'hr'].includes(t.type))) {
      t.attrSet('data-line', String(t.map[0] + 1))
      t.attrSet('data-end', String(t.map[1]))
    }
  }
  article.innerHTML = DOMPurify.sanitize(md.renderer.render(tokens, md.options, env), {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['img', 'video', 'audio', 'style', 'form', 'iframe'],
  })
  // Markdown-it puts fence attributes on <code>. Anchor its entire block, including the padding.
  for (const code of article.querySelectorAll('pre > code[data-line]')) {
    const pre = code.parentElement
    pre.dataset.line = code.dataset.line
    pre.dataset.end = code.dataset.end
    delete code.dataset.line
    delete code.dataset.end
    const lang = [...code.classList].find((name) => name.startsWith('language-'))
    if (lang) pre.dataset.language = lang.slice(9)
  }
  for (const list of article.querySelectorAll('ol')) {
    const last = list.start + list.children.length - 1
    list.style.setProperty('--digits', String(last).length)
  }
  colorPreview(article)
  decorateTables(article)
  media.render(article)
  refreshNotes()
}
function decorateTables(root) {
  for (const table of root.querySelectorAll('table')) {
    const wrap = document.createElement('div')
    wrap.className = 'grid'
    table.replaceWith(wrap)
    wrap.append(table)
    const cols = table.rows[0].cells.length
    table.style.minWidth = cols <= 3 ? '0' : cols * 112 + 'px'
    for (const td of table.querySelectorAll('td:first-child')) {
      const code = td.lastElementChild
      if (code?.matches('code') && code.textContent.length > 15 && code === td.lastChild) {
        td.classList.add('tool')
        const parts = code.textContent.split(/(?<=_)/)
        code.replaceChildren(
          ...parts.flatMap((part, i) => (i ? [document.createElement('wbr'), part] : [part])),
        )
      }
    }
  }
}
const extensions = [
  history(),
  keymap.of([...historyKeymap, ...defaultKeymap]),
  markdown({ extensions: [GFM], codeLanguages: codeLanguage }),
  syntaxHighlighting(codeColors),
  codeBlocks,
  modeConfig.of([]),
  EditorView.lineWrapping,
  EditorView.contentAttributes.of({ 'aria-label': '编辑 Markdown', spellcheck: 'false' }),
  syntaxHighlighting(
    HighlightStyle.define([
      { tag: tags.strong, class: 'cm-bold' },
      { tag: tags.heading, class: 'cm-heading' },
      { tag: tags.monospace, class: 'cm-code' },
      { tag: tags.processingInstruction, class: 'cm-marker' },
    ]),
  ),
  EditorView.updateListener.of((u) => {
    if (u.docChanged) {
      cancelRestore()
      status()
      if (reading()) render()
      if (!$('outline').hidden) buildOutline()
      if (!$('search').hidden) queueMicrotask(() => search(0, false))
    }
  }),
]
function selectMode(isRead, instant = false) {
  cancelRestore()
  mode = isRead ? 'read' : instant ? 'live' : 'edit'
  dismiss()
  if (view) view.dispatch({ effects: modeConfig.reconfigure(instant ? live : []) })
  $('live').setAttribute('aria-pressed', String(instant))
  $('editor').hidden = isRead
  $('preview').hidden = !isRead
  refreshNotes()
  $('read').setAttribute('aria-pressed', String(isRead))
  $('edit').setAttribute('aria-pressed', String(!isRead && !instant))
}
function openEditor(selection, instant = true) {
  if (!writable || !view) return
  const point = selection ? null : reading() ? fromReader(article) : fromEditor(view)
  if (!selection && reading()) {
    const doc = view.state.doc
    // A quick preview shouldn't move a visible caret, even within a paragraph.
    const cursorLine = doc.lineAt(view.state.selection.main.head).number
    if (!caretInReader(article, cursorLine)) selection = { anchor: doc.line(point.line ?? doc.lines).from }
  }
  selectMode(false, instant)
  view.requestMeasure()
  view.dispatch({ selection, scrollIntoView: !point })
  view.focus()
  if (point) restore(point, view)
  // Switching between editors may keep the same DOM range and emit no selectionchange.
  if (!view.state.selection.main.empty) requestAnimationFrame(showToolbar)
}
function preview() {
  if (!view || reading()) return
  const point = fromEditor(view)
  selectMode(true)
  render()
  $('preview').focus({ preventScroll: true })
  restore(point, view, article)
}
// Only change a rendered selection if the same text can be located unambiguously in its source.
function locate() {
  const sel = getSelection()
  if (!sel?.rangeCount || sel.isCollapsed) return
  const r = sel.getRangeAt(0),
    text = r.toString()
  const block = r.startContainer.parentElement?.closest('[data-line]')
  if (!block || !article.contains(block) || !block.contains(r.endContainer) || !text.trim()) return
  const doc = view.state.doc,
    start = doc.line(+block.dataset.line).from
  const raw = doc.sliceString(start, doc.line(+block.dataset.end).to)
  const offsets = (s) => {
    const out = []
    for (let i = 0; (i = s.indexOf(text, i)) !== -1; i += text.length) out.push(i)
    return out
  }
  const before = r.cloneRange()
  before.selectNodeContents(block)
  before.setEnd(r.startContainer, r.startOffset)
  const positions = offsets(raw),
    shown = offsets(block.textContent)
  const index = shown.indexOf(before.toString().length)
  if (index < 0 || positions.length !== shown.length || r.startContainer.parentElement.closest('code')) return
  const anchor = start + positions[index]
  return { anchor, head: anchor + text.length }
}
function format(key = 'b') {
  if (!writable || !view) return
  const wasReading = reading()
  const range = wasReading && getSelection()?.rangeCount ? getSelection().getRangeAt(0) : null
  const parent = range?.startContainer.parentElement
  const strong = parent?.closest('strong')
  if (key === 'b' && strong && range.toString() !== strong.textContent) {
    status('请选择完整的粗体文字，或切到编辑模式', true)
    return
  }
  const selected = wasReading ? locate() : view.state.selection.main
  if (!selected) {
    if (getSelection()?.toString()) {
      status('请在编辑模式中选择这段文字', true)
      return
    }
    openEditor()
    format(key)
    return
  }
  const line = parent?.closest('[data-line]')
  const prefix = range?.cloneRange()
  if (line) {
    prefix.selectNodeContents(line)
    prefix.setEnd(range.startContainer, range.startOffset)
  }
  const doc = view.state.doc
  let from = Math.min(selected.anchor, selected.head),
    to = Math.max(selected.anchor, selected.head)
  let text = doc.sliceString(from, to)
  if (key === 'table') {
    const end = doc.lineAt(to).to
    const insert = (doc.length ? '\n\n' : '') + '| 标题一 | 标题二 |\n| --- | --- |\n| 内容 | 内容 |\n\n'
    if (mode !== 'live') openEditor({ anchor: end })
    view.dispatch({
      changes: { from: end, insert },
      selection: { anchor: end + insert.length },
      scrollIntoView: true,
    })
    view.focus()
    return
  }
  if (['list', 'quote'].includes(key) || /^\d$/.test(key)) {
    const changes = []
    const lastLine = doc.lineAt(from === to ? to : to - 1).number
    for (let i = doc.lineAt(from).number; i <= lastLine; i++) {
      const l = doc.line(i)
      if (wasReading && parent?.closest('table')) {
        status('请在表格外设置段落格式', true)
        return
      }
      const regex = key === 'quote' ? /^> / : key === 'list' ? /^(?:[-*+]|\d+\.) / : /^#{1,6} /
      const old = regex.exec(l.text)?.[0] || ''
      const next = key === 'quote' ? '> ' : key === 'list' ? '- ' : key === '0' ? '' : '#'.repeat(+key) + ' '
      changes.push({ from: l.from, to: l.from + old.length, insert: old === next ? '' : next })
    }
    view.dispatch({ changes, annotations: Transaction.userEvent.of('input.format') })
    if (!wasReading) view.focus()
    return
  }
  if (key === 'k' && !text) {
    text = '链接文字'
  }
  if (text.includes('\n')) {
    status('请在同一行内选择文字', true)
    return
  }
  if (text.trim()) {
    from += text.length - text.trimStart().length
    to -= text.length - text.trimEnd().length
    text = text.trim()
  }
  const left = { b: '**', i: '*', d: '~~', u: '<u>', e: String.fromCharCode(96), k: '[' }[key]
  if (!left) return
  const right = key === 'u' ? '</u>' : key === 'k' ? '](https://)' : left
  const wrapped = text.length >= left.length + right.length && text.startsWith(left) && text.endsWith(right)
  const around =
    from >= left.length &&
    doc.sliceString(from - left.length, from) === left &&
    doc.sliceString(to, to + right.length) === right &&
    !(key === 'i' && doc.sliceString(Math.max(0, from - 2), from) === '**')
  if (wasReading && key === 'b' && strong && !around) {
    status('请在源码模式修改此处的标记', true)
    return
  }
  if (around && !wrapped) {
    from -= left.length
    to += right.length
  }
  if (wrapped) text = text.slice(left.length, -right.length)
  const remove = wrapped || around
  const insert = remove ? text : left + text + right
  if (key === 'k' && !remove) {
    const anchor = from + text.length + 3
    if (wasReading) openEditor({ anchor: from })
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor, head: anchor + 8 },
      scrollIntoView: true,
    })
    view.focus()
    return
  }
  const anchor = from + (remove ? 0 : left.length)
  const offset = line ? prefix.toString().length : 0
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor, head: anchor + text.length },
    annotations: Transaction.userEvent.of('input.format'),
    scrollIntoView: !wasReading,
  })
  if (wasReading) {
    getSelection().removeAllRanges()
    $('preview').focus({ preventScroll: true })
    // Keep the same visible range selected so a second shortcut reverses the change.
    const updated = line && article.querySelector(line.tagName + '[data-line="' + line.dataset.line + '"]')
    if (updated && updated.textContent === line.textContent) {
      const nodes = document.createTreeWalker(updated, NodeFilter.SHOW_TEXT)
      let begin = offset,
        node
      while ((node = nodes.nextNode())) {
        if (begin < node.length) {
          if (node.data.slice(begin, begin + text.length) === text)
            getSelection().setBaseAndExtent(node, begin, node, begin + text.length)
          break
        }
        begin -= node.length
      }
    }
  } else view.focus()
}
$('read').onclick = preview
for (const id of ['edit', 'live']) {
  $(id).onmousedown = (e) => e.preventDefault()
  $(id).onclick = () => openEditor(reading() ? locate() : null, id === 'live')
}
$('save').onclick = save
article.ondblclick = (e) => {
  if (!writable || e.target.closest('.visual,.picture')) return
  const target = e.target.closest('td,th')
  if (target) {
    const table = target.closest('table'),
      row = target.parentElement.rowIndex,
      col = target.cellIndex
    const anchor = view.state.doc.line(+table.dataset.line).from
    openEditor({ anchor })
    requestAnimationFrame(() => {
      const grid = $('editor').querySelector('.live-grid[data-from="' + anchor + '"] table')
      grid?.rows[row]?.cells[col]?.click()
    })
    return
  }
  const line = +(e.target.closest('[data-line]')?.dataset.line || 1)
  openEditor(locate() || { anchor: view.state.doc.line(line).from })
}
article.onclick = (e) => {
  const link = e.target.closest('a')
  if (!link) return
  e.preventDefault()
  if (/^https?:\/\//i.test(link.getAttribute('href') || ''))
    app.openLink({ url: link.href }).catch(() => status('无法打开链接', true))
}
// Table mutations are one history step. A pending cell cannot overwrite newer source.
function closeCell() {
  cell?.el.classList.remove('selected')
  cell = null
  $('cell').hidden = true
}
function openCell(from, raw, index, col, el) {
  if (!writable) return
  if (cell) {
    if (cell.el === el) return
    const changed = cell.original !== $('value').value
    if (!finishCell()) return
    if (changed) {
      const next = $('editor').querySelector('.live-grid[data-from="' + from + '"] table')
      next?.rows[index]?.cells[col]?.click()
      return
    }
  }
  dismiss()
  const row = index === 0 ? 0 : index + 1
  const rows = parseTable(raw)
  const original = rows[row].cells[col].trim()
  cell = { el, row, col, from, raw, original }
  el.classList.add('selected')
  $('cell').hidden = false
  $('value').value = original
  $('value').placeholder = '第 ' + (index + 1) + ' 行 · 第 ' + (col + 1) + ' 列'
  document.querySelector('[data-action="delRow"]').disabled = !row
  document.querySelector('[data-action="delCol"]').disabled = rows[0].cells.length === 1
  $('value').focus({ preventScroll: true })
  $('value').select()
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
function finishCell(action) {
  if (!cell) return true
  const { from, raw, row, col, original } = cell
  const value = $('value').value
  const insert = !action && value === original ? raw : editTable(raw, row, col, value, action)
  if (!insert || view.state.doc.sliceString(from, from + raw.length) !== raw) {
    status('表格已变化，请复制输入后取消并重新编辑', true)
    return false
  }
  closeCell()
  if (insert !== raw)
    view.dispatch({
      changes: { from, to: from + raw.length, insert },
      selection: { anchor: from },
      annotations: Transaction.userEvent.of('input.table'),
    })
  status()
  return true
}
$('value').oninput = () => status()
$('cell').onclick = (e) => {
  if (e.target.id === 'cancel') {
    closeCell()
    status()
    view.focus()
  } else if (e.target.matches('button') && finishCell(e.target.dataset.action)) view.focus()
}
$('value').onkeydown = (e) => {
  if (e.isComposing) return
  if (e.key === 'Enter') {
    e.preventDefault()
    $('apply').click()
  }
  if (e.key === 'Tab' && cell) {
    e.preventDefault()
    const { from, el, col } = cell
    const n = el.parentElement.cells.length
    const index = el.parentElement.rowIndex * n + col + (e.shiftKey ? -1 : 1)
    if (!finishCell()) return
    const t = $('editor').querySelector('.live-grid[data-from="' + from + '"] table')
    const next = t?.rows[Math.floor(index / n)]?.cells[index % n]
    if (next) next.click()
    else view.focus()
  }
}
// Outline is rebuilt from block tokens so fenced examples never become headings.
function setBranch(toggle, expand) {
  const box = toggle.parentElement.nextElementSibling
  box.hidden = !expand
  toggle.textContent = expand ? '⌄' : '›'
  toggle.setAttribute('aria-expanded', String(expand))
  toggle.setAttribute('aria-label', (expand ? '折叠 ' : '展开 ') + toggle.nextElementSibling.title)
}
function buildOutline() {
  const tokens = md.parse(view.state.doc.toString(), {})
  const root = $('outline')
  root.replaceChildren()
  const controls = document.createElement('div')
  controls.className = 'outlineTools'
  for (const expand of [true, false]) {
    const button = document.createElement('button')
    button.textContent = expand ? '全部展开' : '全部折叠'
    button.onclick = () => {
      for (const toggle of root.querySelectorAll('.entry button:first-child'))
        if ((toggle.getAttribute('aria-expanded') === 'true') !== expand) setBranch(toggle, expand)
      followSection()
    }
    controls.append(button)
  }
  const stack = [{ level: 0, box: root }]
  tokens.forEach((t, i) => {
    if (t.type !== 'heading_open') return
    const level = +t.tag[1],
      title =
        tokens[i + 1].children
          .filter((c) => c.type === 'text' || c.type === 'code_inline')
          .map((c) => c.content)
          .join('') || tokens[i + 1].content
    while (stack.at(-1).level >= level) stack.pop()
    const wrap = document.createElement('div'),
      row = document.createElement('div'),
      box = document.createElement('div')
    row.className = 'entry'
    box.className = 'branches'
    const toggle = document.createElement('button'),
      button = document.createElement('button')
    toggle.textContent = '⌄'
    toggle.setAttribute('aria-label', '折叠 ' + title)
    toggle.setAttribute('aria-expanded', 'true')
    toggle.onclick = () => {
      setBranch(toggle, box.hidden)
      followSection()
    }
    button.textContent = title
    button.title = title
    button.dataset.start = t.map[0] + 1
    button.onclick = () => {
      dismiss()
      const line = t.map[0] + 1
      if (reading())
        article.querySelector(t.tag + '[data-line="' + line + '"]')?.scrollIntoView({ block: 'start' })
      else {
        const anchor = view.state.doc.line(line).to
        view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'start' }) })
        view.focus()
      }
    }
    row.append(toggle, button)
    wrap.append(row, box)
    stack.at(-1).box.append(wrap)
    stack.push({ level, box })
  })
  if (!root.children.length) root.textContent = '文档中暂无标题'
  else root.prepend(controls)
  followSection()
}
function followSection() {
  const root = $('outline')
  if (root.hidden || !view) return
  const buttons = [...root.querySelectorAll('[data-start]')]
  if (!buttons.length) return
  let line = 1
  if (reading()) {
    const top = $('preview').getBoundingClientRect().top + 24
    for (const heading of article.querySelectorAll(':is(h1,h2,h3,h4,h5,h6)[data-line]')) {
      if (heading.getBoundingClientRect().top > top) break
      line = +heading.dataset.line
    }
  } else {
    line = view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop + 10).from).number
  }
  let target = buttons.filter((b) => +b.dataset.start <= line).at(-1) || buttons[0]
  while (target?.closest('[hidden]'))
    target = target.closest('[hidden]').previousElementSibling?.querySelector('[data-start]')
  const old = root.querySelector('[aria-current]')
  if (!target || old === target) return
  old?.removeAttribute('aria-current')
  target.setAttribute('aria-current', 'location')
  const delta = target.getBoundingClientRect().top - root.getBoundingClientRect().top
  if (delta < 40 || delta + 32 > root.clientHeight) root.scrollTop += delta - root.clientHeight / 2
}
let outlineFrame
document.addEventListener(
  'scroll',
  (e) => {
    if ($('outline').hidden || !view || ![view.scrollDOM, $('preview')].includes(e.target)) return
    cancelAnimationFrame(outlineFrame)
    outlineFrame = requestAnimationFrame(followSection)
  },
  true,
)

$('toc').onclick = () => {
  if (!view) return
  const show = $('outline').hidden
  dismiss()
  if (show) {
    buildOutline()
    $('outline').hidden = false
    followSection()
    $('toc').setAttribute('aria-expanded', 'true')
  }
}
let current = 0
function search(step = 0, jump = true) {
  if (!view) return
  const term = $('query').value
  CSS.highlights.delete('matches')
  CSS.highlights.delete('chosen')
  if (!term) {
    $('count').textContent = ''
    return
  }
  const hits = []
  const re = new RegExp(term.replace(/[.*+?^$()|[\]\\]/g, '\\$&'), 'giu')
  if (reading()) {
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT)
    let n
    while ((n = walker.nextNode())) {
      if (n.parentElement.closest('[hidden],.visual-tools')) continue
      for (const m of n.data.matchAll(re)) {
        const r = new Range()
        r.setStart(n, m.index)
        r.setEnd(n, m.index + m[0].length)
        hits.push(r)
      }
    }
  } else for (const m of view.state.doc.toString().matchAll(re)) hits.push(m.index)
  current = hits.length ? (current + step + hits.length) % hits.length : 0
  $('count').textContent = hits.length ? current + 1 + ' / ' + hits.length : '无匹配'
  if (!hits.length) return
  const hit = hits[current]
  if (reading()) {
    const all = new Highlight()
    for (const h of hits) all.add(h)
    CSS.highlights.set('matches', all)
    CSS.highlights.set('chosen', new Highlight(hit))
    if (jump)
      $('preview').scrollTop +=
        hit.getBoundingClientRect().top -
        $('preview').getBoundingClientRect().top -
        $('preview').clientHeight / 3
  } else if (jump) {
    const selection = { anchor: hit, head: hit + term.length }
    const effects = [EditorView.scrollIntoView(hit, { y: 'center' })]
    if (mode === 'live') {
      let node = syntaxTree(view.state).resolveInner(hit, 1)
      while (node && node.name !== 'Table') node = node.parent
      if (node) selectMode(false, false)
    }
    view.dispatch({ selection, effects })
  }
}
function find() {
  if (!view) return
  if (cell && !finishCell()) return
  dismiss()
  $('search').hidden = false
  $('query').focus()
  $('query').select()
  current = 0
  search()
}
$('find').onclick = find
$('query').oninput = () => {
  current = 0
  search()
}
$('query').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault()
    search(e.shiftKey ? -1 : 1)
  }
}
$('prev').onclick = () => search(-1)
$('next').onclick = () => search(1)
$('closeFind').onclick = () => {
  $('search').hidden = true
  CSS.highlights.delete('matches')
  CSS.highlights.delete('chosen')
  if (reading()) $('preview').focus()
  else view.focus()
}
function dismiss() {
  $('outline').hidden = $('levels').hidden = $('bar').hidden = true
  $('toc').setAttribute('aria-expanded', 'false')
  toolbarPinned = false
}
function place(box, x, y, below) {
  box.hidden = false
  const top = y - box.offsetHeight - 9
  box.style.left = Math.max(6, Math.min(innerWidth - box.offsetWidth - 6, x - box.offsetWidth / 2)) + 'px'
  box.style.top = Math.max(4, Math.min(innerHeight - box.offsetHeight - 4, top > 50 ? top : below + 8)) + 'px'
}
function showToolbar() {
  if (
    $('zoom').open ||
    !view ||
    cell ||
    toolbarPinned ||
    !$('outline').hidden ||
    $('request').open ||
    $('review').open
  )
    return
  if (document.activeElement?.matches('input')) return
  const sel = getSelection()
  const area = reading() ? article : view.contentDOM
  if (
    !sel?.rangeCount ||
    sel.isCollapsed ||
    !area.contains(sel.anchorNode) ||
    !area.contains(sel.focusNode)
  ) {
    $('bar').hidden = $('levels').hidden = true
    return
  }
  const r = sel.getRangeAt(0).getBoundingClientRect()
  if (!r.width || r.bottom < 55 || r.top > innerHeight) {
    $('bar').hidden = true
    return
  }
  $('bar').classList.toggle('readonly', !writable)
  $('typeSize').hidden = true
  $('chatActions').hidden = false
  place($('bar'), r.x + r.width / 2, r.top, r.bottom)
}
let tick
document.addEventListener('selectionchange', () => {
  cancelAnimationFrame(tick)
  tick = requestAnimationFrame(showToolbar)
})
document.addEventListener(
  'scroll',
  (e) => {
    if (!toolbarPinned && !$('bar').contains(e.target)) $('bar').hidden = $('levels').hidden = true
  },
  true,
)
// Keep presentation preferences separate from document contents and from the system zoom.
let fontSize = 0
function setSize(size) {
  const anchor = readingAnchor()
  fontSize = size === 0 ? 0 : Math.min(32, Math.max(10, size))
  if (fontSize) document.documentElement.style.setProperty('--reading-size', fontSize + 'px')
  else document.documentElement.style.removeProperty('--reading-size')
  $('pixels').textContent = (fontSize || Math.round(parseFloat(getComputedStyle(article).fontSize))) + ' px'
  $('smaller').disabled = fontSize === 10
  $('larger').disabled = fontSize === 32
  if (anchor) {
    const target = article.querySelector(
      anchor.tag + '[data-line="' + view.state.doc.lineAt(anchor.pos).number + '"]',
    )
    if (target) $('preview').scrollTop += target.getBoundingClientRect().top - anchor.y
  }
  view?.requestMeasure()
  try {
    sessionStorage.setItem('jujube-size', String(fontSize))
  } catch {}
}
let initialSize = 0
try {
  initialSize = Number(sessionStorage.getItem('jujube-size')) || 0
} catch {}
setSize(initialSize)
$('smaller').onclick = () => setSize(parseInt($('pixels').textContent) - 1)
$('larger').onclick = () => setSize(parseInt($('pixels').textContent) + 1)
$('resetSize').onclick = () => setSize(0)
$('more').onmousedown = (e) => e.preventDefault()
$('more').onclick = () => {
  const was = toolbarPinned
  dismiss()
  if (!was) {
    toolbarPinned = true
    if (!fontSize) setSize(0)
    $('typeSize').hidden = false
    $('bar').classList.toggle('readonly', !writable)
    $('chatActions').hidden = true
    place($('bar'), innerWidth, 0, document.querySelector('header').offsetHeight)
  }
}
for (let n = 0; n <= 6; n++) {
  const b = document.createElement('button')
  b.textContent = n ? 'H' + n : '正文'
  b.dataset.fmt = String(n)
  $('levels').append(b)
}
for (const el of [$('bar'), $('levels')]) {
  el.onmousedown = (e) => e.preventDefault()
  el.onclick = (e) => {
    const k = e.target.closest('button')?.dataset.fmt
    if (!k) return
    if (k === 'h') {
      const r = $('bar').getBoundingClientRect()
      place($('levels'), r.x + r.width / 2, 0, r.bottom)
      return
    }
    dismiss()
    format(k)
  }
}
document.addEventListener(
  'pointerdown',
  (e) => {
    if (cell && !e.target.closest('#cell,.live-grid td,.live-grid th')) finishCell()
    if (!e.target.closest('#bar,#levels,#more,#outline,#toc')) dismiss()
  },
  true,
)
window.addEventListener(
  'keydown',
  (e) => {
    if (e.isComposing || !view || $('zoom').open || $('request').open || $('review').open) return
    if (e.key === 'Escape') {
      if (cell) $('cancel').click()
      else if (!$('search').hidden) $('closeFind').click()
      dismiss()
      e.preventDefault()
      return
    }
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return
    const k = e.key.toLowerCase()
    const alternative = e.ctrlKey && !e.metaKey && e.shiftKey && /^[bfkui]$/.test(k)
    let action
    if (k === 'f' && (!e.shiftKey || alternative)) action = find
    else if (!writable) return
    else if (k === 's' && !e.shiftKey) action = save
    else if (e.target.matches?.('input')) return
    else if (k === 'z') action = () => (e.shiftKey ? redo : undo)(view)
    else if (alternative || (!e.shiftKey && /^[biuek1-6]$/.test(k))) action = () => format(k)
    else if (e.shiftKey && k === 'x') action = () => format('d')
    if (action) {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (!e.repeat) action()
    }
  },
  true,
)
window.addEventListener('beforeunload', (e) => {
  if (dirty()) {
    e.preventDefault()
    e.returnValue = true
  }
})

// A paste is a single undo step. Never apply an async file read to a different revision.
let adding = false
async function insertPictures(files) {
  if (!view || !writable || cell || adding || !files.length) return
  if (reading()) {
    // Insert after a visible block without replacing an old editor selection.
    const anchor = readingAnchor()
    const doc = view.state.doc
    const block = anchor
      ? article.querySelector(anchor.tag + '[data-line="' + doc.lineAt(anchor.pos).number + '"]')
      : article.querySelector('[data-end]')
    openEditor({ anchor: block ? doc.line(+block.dataset.end).to : doc.length })
  }
  const doc = view.state.doc,
    { from, to } = view.state.selection.main
  adding = true
  status('正在插入图片…')
  try {
    const images = await Promise.all(files.map((file) => media.prepare(file)))
    if (!writable || view.state.doc !== doc || conflict || reading())
      return status('文档已变化，请重新插入图片', true)
    const insert = (from > doc.lineAt(from).from ? '\n\n' : '') + images.join('\n\n') + '\n\n'
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length },
      annotations: Transaction.userEvent.of('input.paste'),
      scrollIntoView: true,
    })
    view.focus()
    status('保存时写入 assets/ 目录')
  } catch {
    status('请选择 8 MB 以内的 PNG、JPEG、GIF、WebP 或 AVIF 图片', true)
  } finally {
    adding = false
  }
}
$('editor').addEventListener(
  'paste',
  (e) => {
    const files = Array.from(e.clipboardData?.files || []).filter((file) => file.type.startsWith('image/'))
    if (!files.length) return
    e.preventDefault()
    e.stopImmediatePropagation()
    insertPictures(files)
  },
  true,
)
$('insertPicture').onclick = () => {
  dismiss()
  $('filePicker').click()
}
$('filePicker').onchange = (e) => {
  insertPictures([...e.target.files])
  e.target.value = ''
}
async function save() {
  if (adding) return status('图片插入完成后请再保存', true)
  if (cell && !finishCell()) return
  if (!writable || !dirty() || saving || conflict) return
  const snapshot = view.state.doc
  seq++
  saving = true
  status()
  let msg = ''
  try {
    const text = bom + snapshot.sliceString(0, snapshot.length, eol)
    try {
      await media.flush(text)
    } catch {
      msg = '图片保存失败，文档未写入，草稿已保留'
      return
    }
    const result = await ext.resources.write(uri, {
      ifMatch: etag,
      text,
    })
    if (result.outcome === 'saved') {
      etag = result.etag
      base = snapshot
    } else if (result.outcome === 'conflict') conflict = true
    else msg = '文件太大，未保存'
  } catch {
    msg = '保存失败，草稿仍在，请重试'
  } finally {
    saving = false
    status(msg, !!msg)
    if (refreshPending) {
      refreshPending = false
      refresh()
    }
  }
}
// Map the two unchanged ends to their new offsets; the middle may have been rewritten.
function externalChange(before, after, pivot) {
  const n = Math.min(before.length, after.length)
  let start = 0,
    tail = 0
  while (start < n && before[start] === after[start]) start++
  while (tail < n - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++
  // If both ends changed, align the unchanged text around the current viewport first.
  if (pivot > start && pivot < before.length - tail) {
    for (const radius of [80, 24, 8]) {
      const left = Math.max(start, pivot - radius),
        right = Math.min(before.length - tail, pivot + radius)
      const part = before.slice(left, right),
        at = after.indexOf(part, start)
      if (at >= start && at + part.length <= after.length - tail && after.indexOf(part, at + 1) < 0) {
        return ChangeSet.of(
          [
            { from: start, to: left, insert: after.slice(start, at) },
            {
              from: right,
              to: before.length - tail,
              insert: after.slice(at + part.length, after.length - tail),
            },
          ],
          before.length,
        )
      }
    }
  }
  return ChangeSet.of(
    { from: start, to: before.length - tail, insert: after.slice(start, after.length - tail) },
    before.length,
  )
}
function readingAnchor() {
  if (!view || !reading() || !$('preview').scrollTop) return null
  const edge = $('preview').getBoundingClientRect().top
  const node = [...article.querySelectorAll('[data-line]')].find(
    (el) => el.getBoundingClientRect().bottom > edge,
  )
  if (!node) return null
  return {
    tag: node.tagName,
    pos: view.state.doc.line(+node.dataset.line).from,
    y: node.getBoundingClientRect().top,
  }
}
async function refresh() {
  if (saving) {
    refreshPending = true
    return
  }
  const request = ++seq
  try {
    const res = await ext.resources.read({ uri, representation: 'text' })
    if (request !== seq) return
    if (saving) {
      refreshPending = true
      return
    }
    const item = res.contents.find((c) => c.uri === uri) || res.contents[0]
    if (typeof item?.text !== 'string') throw Error()
    const meta = item.openaiMetadata
    if (view && meta?.etag && etag === meta.etag && (meta.writable === true || !writable)) return
    if (dirty()) {
      conflict = true
      status()
      return
    }
    if (cell) closeCell()
    const top = $('preview').scrollTop
    const anchor = readingAnchor()
    const snapshot = reading() ? null : view?.scrollSnapshot()
    const oldMode = mode
    const focused = view?.hasFocus
    dismiss()
    const pos = view?.state.selection.main.head || 0
    bom = item.text.startsWith('\uFEFF') ? '\uFEFF' : ''
    const raw = item.text.slice(bom.length)
    eol = raw.match(/\r\n|\r|\n/)?.[0] || '\n'
    const text = raw.replace(/\r\n?/g, '\n')
    const pivot = anchor?.pos ?? (!reading() ? view.lineBlockAtHeight(view.scrollDOM.scrollTop).from : pos)
    const changes = view ? externalChange(view.state.doc.toString(), text, pivot) : null
    etag = meta?.etag
    writable = meta?.writable === true && !!etag && raw === text.replaceAll('\n', eol)
    conflict = false
    const state = EditorState.create({
      doc: text,
      selection: { anchor: changes ? changes.mapPos(pos, 1) : 0 },
      extensions,
    })
    base = state.doc
    if (!view) view = new EditorView({ state, parent: $('editor') })
    else view.setState(state)
    selectMode(!writable || oldMode === 'read', writable && oldMode === 'live')
    render()
    $('preview').scrollTop = top
    if (anchor && changes) {
      const line = state.doc.lineAt(changes.mapPos(anchor.pos, 1)).number
      const target = article.querySelector(anchor.tag + '[data-line="' + line + '"]')
      if (target) $('preview').scrollTop += target.getBoundingClientRect().top - anchor.y
    }
    if (!reading()) {
      if (focused) view.focus()
      if (snapshot) view.dispatch({ effects: snapshot.map(changes) || [] })
    }
    if (!$('search').hidden) search(0, false)
    status()
  } catch {
    status('读取失败，请重新打开文件', true)
  }
}
function theme(ctx) {
  document.documentElement.dataset.theme =
    ctx?.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
}
theme()
app.onhostcontextchanged = (ctx) => theme(ctx)
app.ontoolinput = async ({ arguments: args }) => {
  const next = args?.file?.resourceUri
  if (!next || !ext.resources) {
    status('需要支持文件读写的桌面版本', true)
    return
  }
  if (uri === next) return
  if (uri) {
    status('请在新标签打开其他文件', true)
    return
  }
  fileName = args.file.name?.split(/[\\/]/).pop() || fileName
  uri = next
  ext.resources.addUpdateHandler(({ params }) => {
    if (params.uri === uri) refresh()
  })
  try {
    await ext.resources.subscribe({ uri }, { timeout: 2000 })
  } catch {
    window.addEventListener('focus', () => {
      if (!dirty()) refresh()
    })
    setInterval(() => {
      if (!document.hidden && !dirty() && !saving) refresh()
    }, 5000)
  }
  await refresh()
}
app
  .connect()
  .then(() => theme(app.getHostContext()))
  .catch(() => status('请从 Codex 文件查看器打开', true))
