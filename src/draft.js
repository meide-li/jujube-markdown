import { initNotes, anchorFor } from './notes.js'
// Only the user can initiate a draft request. Never downgrade to a plain ui/message.
import { parser } from '@lezer/markdown'

// Keep a link's label when quoting formatted text. Source mode intentionally quotes raw Markdown.
function visibleLinks(text) {
  if (!text.includes(']')) return text
  let start = 0,
    result = ''
  parser.parse(text).iterate({
    enter(node) {
      if (node.name !== 'Link' && node.name !== 'Image') return
      const marks = node.node.getChildren('LinkMark')
      if (marks.length < 2) return
      result += text.slice(start, node.from) + text.slice(marks[0].to, marks[1].from)
      start = node.to
      return false
    },
  })
  return result + text.slice(start)
}
const $ = (id) => document.getElementById(id)
const dialog = $('request')
const instruction = $('instruction')
const note = $('draftNotice')
let current = null,
  busy = false,
  timer

function notice(message) {
  clearTimeout(timer)
  note.textContent = message
  note.hidden = false
  timer = setTimeout(() => {
    note.hidden = true
  }, 3200)
}

function capture({ view, article, reading, mode, locate, name, dirty, conflict }) {
  const doc = view.state.doc
  let text = '',
    location = ''
  const lines = (a, b) => (a === b ? '第 ' + a + ' 行' : '第 ' + a + '–' + b + ' 行')
  const span = (from, to) => lines(doc.lineAt(from).number, doc.lineAt(Math.max(from, to - 1)).number)
  if (reading) {
    const sel = getSelection()
    if (
      !sel?.rangeCount ||
      sel.isCollapsed ||
      !article.contains(sel.anchorNode) ||
      !article.contains(sel.focusNode)
    )
      return
    text = sel.toString()
    const source = locate()
    if (source) location = span(source.anchor, source.head)
    else {
      // Rendered inline marks may have no 1:1 source offset. Label the block rather than guessing.
      const r = sel.getRangeAt(0)
      const block = (n) => (n.nodeType === 1 ? n : n.parentElement)?.closest('[data-line]')
      const a = block(r.startContainer),
        b = block(r.endContainer)
      if (a && b) location = '所在区块 ' + lines(+a.dataset.line, +b.dataset.end)
    }
  } else {
    const { from, to, empty } = view.state.selection.main
    if (empty) return
    text = doc.sliceString(from, to)
    if (mode === 'live') text = visibleLinks(text)
    location = span(from, to)
  }
  if (!text.trim()) return
  const title = [name, location, conflict ? '外部文件已更改' : dirty ? '未保存的草稿' : '']
    .filter(Boolean)
    .join(' · ')
  return { title, text, doc, anchor: reading ? anchorFor(getSelection().getRangeAt(0)) : null }
}

function preview(item) {
  return (
    item.title +
    '\n' +
    item.text
      .split(/\r?\n/)
      .map((line) => '> ' + line)
      .join('\n')
  )
}

export function initDraft({ app, ext, context, dismiss }) {
  const notes = initNotes({ context, dismiss, send, preview, isBusy: () => busy })
  const stage = $('stage')
  const canDraft = () => !!ext.message && !!app.getHostCapabilities()?.message?.text
  function fallback(message, body) {
    $('requestTitle').textContent = '手动添加到对话'
    $('requestNote').textContent = message + ' 请复制下方内容，粘贴到对话输入框。'
    instruction.hidden = stage.hidden = true
    $('excerpt').hidden = true
    $('draftAdd').hidden = true
    $('manual').hidden = false
    $('manual').value = body
    $('draftCancel').textContent = '关闭'
    if (!dialog.open) dialog.showModal()
    $('manual').focus()
    $('manual').select()
  }
  async function append(item, requirement = '') {
    if (busy) return
    const source = preview(item)
    const prompt = requirement ? '请只修改引用的部分，要求如下\n' + requirement : ''
    const content = [{ type: 'text', text: source, _meta: { 'openai/title': item.title } }]
    if (prompt) content.push({ type: 'text', text: '\n' + prompt + '\n' })
    if (context().view.state.doc !== item.doc)
      return fallback('文档已更新，请核对原选区。', content.map((c) => c.text).join('\n'))
    return send(content)
  }
  async function send(content) {
    if (busy) return false
    const manual = () => content.map((c) => c.text).join('\n\n')
    if (!canDraft()) return fallback('当前窗口未提供对话草稿接口。', manual())
    busy = true
    stage.disabled = $('draftAdd').disabled = true
    $('draftCancel').disabled = true
    instruction.readOnly = true
    try {
      const result = await ext.message.send(
        { role: 'user', content, _meta: { 'openai/message': { target: 'active', send: false } } },
        { timeout: 10000 },
      )
      if (result?.isError) throw Error('Draft rejected')
      if (dialog.open) dialog.close()
      notice('已添加到当前对话草稿')
      return true
    } catch {
      fallback('未确认添加成功，请先检查输入框，避免重复。', manual())
    } finally {
      busy = false
      $('draftCancel').disabled = false
      instruction.readOnly = false
    }
  }
  function start(edit) {
    if (busy || dialog.open) return
    const item = capture(context())
    dismiss()
    if (!item) return notice('请重新选中要引用的文字')
    getSelection()?.removeAllRanges()
    if (!edit) return append(item)
    current = item
    $('requestTitle').textContent = '编辑选区'
    $('requestNote').textContent = item.title
    $('excerpt').textContent = item.text
    $('manual').hidden = true
    stage.hidden = instruction.hidden = $('excerpt').hidden = $('draftAdd').hidden = false
    stage.disabled = $('draftAdd').disabled = true
    $('draftCancel').textContent = '取消'
    instruction.value = ''
    dialog.showModal()
    instruction.focus()
  }
  $('toChat').onclick = () => start(false)
  $('askEdit').onclick = () => start(true)
  instruction.oninput = () => {
    stage.disabled = $('draftAdd').disabled = busy || !instruction.value.trim()
  }
  stage.onclick = () => {
    const value = instruction.value.trim()
    if (!value || !current || busy) return
    notes.stage(current, value)
    dialog.close()
    notice('批注已暂存，关闭标签前请加入草稿')
  }
  $('draftAdd').onclick = () => {
    if (current && instruction.value.trim()) append(current, instruction.value.trim())
  }
  $('draftCancel').onclick = () => dialog.close()
  dialog.oncancel = (e) => {
    if (busy) e.preventDefault()
  }
  dialog.onclose = () => {
    current = null
    $('manual').value = instruction.value = $('excerpt').textContent = ''
  }
  return notes.refresh
}
