// Session-only review notes. The document stays untouched, even while markers are visible.
const $ = (id) => document.getElementById(id)
const panel = $('review')
const list = $('reviewList')
const markers = $('markers')

// Store a text offset in the rendered block to distinguish repeated occurrences.
export function anchorFor(range) {
  const start = range.startContainer
  const block = (start.nodeType === 1 ? start : start.parentElement)?.closest('[data-line]')
  if (!block || !block.contains(range.endContainer)) return null
  const prefix = range.cloneRange()
  prefix.selectNodeContents(block)
  prefix.setEnd(start, range.startOffset)
  return {
    tag: block.tagName,
    line: +block.dataset.line,
    offset: prefix.toString().length,
    text: range.toString(),
  }
}

function resolveRange(item, article) {
  if (
    item.range &&
    article.contains(item.range.startContainer) &&
    item.range.toString() === item.anchor?.text
  )
    return item.range
  const a = item.anchor
  const block = a ? article.querySelector(a.tag + '[data-line="' + a.line + '"]') : article
  if (!block) return
  const text = a?.text ?? item.text
  const whole = block.textContent
  const from = a?.offset ?? whole.indexOf(text)
  if (
    !text ||
    from < 0 ||
    whole.slice(from, from + text.length) !== text ||
    (!a && whole.indexOf(text, from + 1) >= 0)
  )
    return
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
  const r = document.createRange()
  let pos = 0,
    node
  while ((node = walker.nextNode())) {
    const end = pos + node.length
    if (pos <= from && from < end) r.setStart(node, from - pos)
    if (from + text.length <= end) {
      r.setEnd(node, from + text.length - pos)
      if (r.toString() === text) {
        item.anchor ??= anchorFor(r)
        item.range = r
        return r
      }
      break
    }
    pos = end
  }
}

export function initNotes({ context, dismiss, send, preview, isBusy }) {
  const items = []
  let frame
  const stale = (item) => {
    const { view, conflict } = context()
    return conflict || !view.state.doc.eq(item.doc)
  }
  function update() {
    $('notes').hidden = !items.length
    $('total').textContent = items.length
    $('notes').setAttribute('aria-label', '查看批注 ' + items.length)
    $('preview').classList.toggle('annotated', !!items.length)
    if (!panel.open) return
    let invalid = false
    for (const [i, item] of items.entries()) {
      const old = stale(item)
      list.children[i].classList.toggle('stale', old)
      if (old || !item.comment.trim()) invalid = true
    }
    $('batch').disabled = invalid || !items.length || isBusy()
    $('reviewTip').textContent = items.some(stale)
      ? '原文有变动，请核对标记的引用，移除后重新选取。'
      : '只在当前标签暂存。加入草稿后，由你决定何时发送。'
  }
  function draw() {
    markers.replaceChildren()
    CSS.highlights.delete('notes')
    if (!items.length) return
    const { reading, article } = context()
    if (!reading) return
    const viewport = $('preview').getBoundingClientRect()
    const highlights = new Highlight()
    highlights.priority = -1
    const left = Math.min(article.getBoundingClientRect().right - 25, viewport.right - 25)
    const positions = []
    items.forEach((item, index) => {
      if (stale(item)) return
      const r = resolveRange(item, article)
      if (!r) return
      highlights.add(r)
      const rect = Array.from(r.getClientRects()).find(
        (b) => b.width && b.height && b.bottom > viewport.top && b.top < viewport.bottom,
      )
      if (!rect) return
      let y = Math.max(viewport.top + 2, rect.top - 1)
      while (positions.some((other) => Math.abs(other - y) < 23)) y += 23
      if (y + 21 > viewport.bottom) return
      positions.push(y)
      const b = document.createElement('button')
      b.textContent = index + 1
      b.setAttribute('aria-label', '编辑批注 ' + (index + 1))
      b.title = item.comment
      b.style.top = y + 'px'
      b.style.left = left + 'px'
      b.onclick = () => open(index)
      markers.append(b)
    })
    CSS.highlights.set('notes', highlights)
  }
  function schedule() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = null
      draw()
    })
  }
  function refresh() {
    if (items.length) {
      update()
      schedule()
    }
  }
  function open(index) {
    if (isBusy() || !items.length) return
    dismiss()
    list.replaceChildren()
    items.forEach((item, i) => {
      const group = document.createElement('section')
      const title = document.createElement('div')
      const label = document.createElement('span')
      label.textContent = i + 1 + ' · ' + item.title
      const remove = document.createElement('button')
      remove.textContent = '移除'
      remove.setAttribute('aria-label', '移除批注 ' + (i + 1))
      remove.onclick = () => {
        items.splice(i, 1)
        if (items.length) open(Math.min(i, items.length - 1))
        else panel.close()
        update()
        schedule()
      }
      const quote = document.createElement('blockquote')
      quote.textContent = item.text
      const comment = document.createElement('textarea')
      comment.value = item.comment
      comment.rows = 2
      comment.setAttribute('aria-label', '批注 ' + (i + 1))
      comment.oninput = () => {
        item.comment = comment.value
        update()
      }
      title.append(label, remove)
      group.append(title, quote, comment)
      list.append(group)
    })
    if (!panel.open) panel.showModal()
    update()
    if (index != null) list.children[index].querySelector('textarea').focus()
    else list.scrollTop = 0
  }
  $('notes').onclick = () => open()
  $('continue').onclick = () => panel.close()
  panel.onclose = () => {
    list.replaceChildren()
    schedule()
  }
  panel.oncancel = (e) => {
    if (isBusy()) e.preventDefault()
  }
  $('batch').onclick = async () => {
    update()
    if ($('batch').disabled) return
    const content = items.map((item, i) => ({
      type: 'text',
      _meta: { 'openai/title': item.title + ' · 批注 ' + (i + 1) },
      text: preview(item) + '\n\n我的批注\n' + item.comment.trim(),
    }))
    panel.close()
    if (await send(content)) items.length = 0
    update()
    schedule()
  }
  $('preview').addEventListener(
    'scroll',
    () => {
      if (items.length) schedule()
    },
    true,
  )
  new ResizeObserver(schedule).observe($('preview'))
  new ResizeObserver(schedule).observe(document.querySelector('article'))
  return {
    refresh,
    stage(item, comment) {
      items.push({ ...item, comment })
      update()
      schedule()
    },
  }
}
