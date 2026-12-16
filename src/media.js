import { diagram } from './diagram.js'
const modal = document.getElementById('zoom')
const make = (tag, cls, label) => {
  const el = document.createElement(tag)
  el.className = cls
  if (label) el.textContent = label
  return el
}
function control(parent, label, title, fn) {
  const b = make('button', '', label)
  b.title = title
  b.setAttribute('aria-label', title)
  b.onclick = fn
  parent.append(b)
  return b
}

function enlarge(image) {
  modal.replaceChildren(viewer(image.cloneNode(), true))
  modal.showModal()
}
modal.onclose = () => modal.replaceChildren()
modal.onclick = (e) => {
  if (e.target === modal) modal.close()
}

// Scale inside a stable viewport and keep the point under the pointer stationary.
function viewer(image, full, source) {
  const box = make('div', 'visual')
  const tools = make('div', 'visual-tools')
  const stage = make('div', 'visual-stage')
  image.draggable = false
  stage.append(image)
  let scale = 1,
    x = 0,
    y = 0,
    drag
  const apply = () => {
    const maxX = Math.max(0, (image.clientWidth * scale - stage.clientWidth) / 2 + 6)
    const maxY = Math.max(0, (image.clientHeight * scale - stage.clientHeight) / 2 + 6)
    x = Math.max(-maxX, Math.min(maxX, x))
    y = Math.max(-maxY, Math.min(maxY, y))
    image.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')'
    reset.textContent = Math.round(scale * 100) + '%'
    less.disabled = scale <= 1
    more.disabled = scale >= 12
    stage.classList.toggle('magnified', scale > 1)
  }
  const change = (value, ev) => {
    const next = Math.max(1, Math.min(12, value))
    const r = stage.getBoundingClientRect()
    const dx = ev ? ev.clientX - r.x - r.width / 2 : 0,
      dy = ev ? ev.clientY - r.y - r.height / 2 : 0
    x = next === 1 ? 0 : dx - ((dx - x) * next) / scale
    y = next === 1 ? 0 : dy - ((dy - y) * next) / scale
    scale = next
    apply()
  }
  const title = make('span', '', full ? image.alt : 'Mermaid')
  tools.append(title)
  if (source) {
    const toggle = control(tools, '源码', '切换图形与源码', () => {
      source.hidden = !source.hidden
      stage.hidden = !source.hidden
      toggle.textContent = source.hidden ? '源码' : '图形'
      for (const b of [less, reset, more, expand]) b.hidden = !source.hidden
    })
    source.hidden = true
  }
  const less = control(tools, '−', '缩小', () => change(scale / 1.25))
  const reset = control(tools, '100%', '适应窗口', () => change(1))
  const more = control(tools, '＋', '放大', () => change(scale * 1.25))
  const expand = full
    ? control(tools, '关闭', '关闭大图', () => modal.close())
    : control(tools, '展开', '查看大图', () => enlarge(image))
  less.disabled = true
  stage.ondblclick = (e) => {
    e.stopPropagation()
    change(scale === 1 ? 2 : 1, e)
  }
  stage.addEventListener(
    'wheel',
    (e) => {
      if (!full && !e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      change(scale * Math.exp(-e.deltaY * 0.004), e)
    },
    { passive: false },
  )
  stage.onpointerdown = (e) => {
    if (scale === 1 || e.button !== 0) return
    stage.setPointerCapture(e.pointerId)
    drag = { x: e.clientX - x, y: e.clientY - y }
  }
  stage.onpointermove = (e) => {
    if (!drag) return
    x = e.clientX - drag.x
    y = e.clientY - drag.y
    apply()
  }
  stage.onlostpointercapture = () => {
    drag = null
  }
  box.ondblclick = (e) => e.stopPropagation()
  box.append(tools, stage)
  if (source) box.append(source)
  return box
}

async function drawDiagram(code) {
  const pre = code.parentElement
  const src = await diagram(code.textContent, document.documentElement.dataset.theme === 'dark')
  if (!pre.isConnected) return
  try {
    if (!src) throw Error()
    const img = new Image()
    img.alt = 'Mermaid 图表'
    img.src = src
    await img.decode()
    if (!pre.isConnected) return
    const parent = pre.parentNode,
      after = pre.nextSibling
    const card = viewer(img, false, pre)
    card.dataset.line=pre.dataset.line
    card.dataset.end=pre.dataset.end
    parent.insertBefore(card, after)
  } catch {
    pre.before(make('div', 'media-error', '图表无法渲染，已保留 Mermaid 源码'))
  }
}

const types = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/gif', 'gif'],
  ['image/webp', 'webp'],
  ['image/avif', 'avif'],
])
const limit = 8 * 1024 * 1024
export function initMedia(app, md) {
  const pending = new Map()
  md.renderer.rules.image = (tokens, i) => {
    const token = tokens[i],
      alt = md.utils.escapeHtml(token.content || '图片')
    const src = md.utils.escapeHtml(token.attrGet('src') || '')
    return (
      '<span class="md-image" data-image="' + src + '" data-alt="' + alt + '">〔图片 · ' + alt + '〕</span>'
    )
  }
  async function load(path) {
    if (pending.has(path)) return pending.get(path)
    if (/^data:image\/(?:png|jpeg|webp|gif|avif);base64,/i.test(path) && path.length < limit * 1.34)
      return path
    if (
      !path ||
      path.startsWith('/') ||
      path.includes(':') ||
      path.includes('\\') ||
      path.split('/').includes('..')
    )
      throw Error()
    const result = await app.callServerTool({ name: 'read_markdown_image', arguments: { path } })
    const item = result.content[0]
    if (
      result.isError ||
      item?.type !== 'image' ||
      (!types.has(item.mimeType) && item.mimeType !== 'image/svg+xml')
    )
      throw Error()
    return 'data:' + item.mimeType + ';base64,' + item.data
  }
  async function picture(el) {
    const alt = el.dataset.alt
    const src = el.dataset.image
    try {
      const img = new Image()
      img.alt = alt
      img.src = await load(decodeURIComponent(src))
      await img.decode()
      const open = make('button', 'picture')
      open.title = '点击放大 · ' + alt
      open.setAttribute('aria-label', '放大图片 ' + alt)
      open.append(img)
      open.onclick = (e) => {
        e.preventDefault()
        e.stopPropagation()
        enlarge(img)
      }
      open.ondblclick = (e) => e.stopPropagation()
      el.replaceChildren(open)
    } catch {
      el.classList.add('media-error')
      el.textContent = alt + ' · ' + (/^(https?:)?\/\//i.test(src) ? '外部图片未加载' : '图片不可用')
    }
  }
  async function prepare(file) {
    const ext = types.get(file.type)
    if (!ext || !file.size || file.size > limit) throw Error()
    const name =
      'jujube-' +
      Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(
        '',
      ) +
      '.' +
      ext
    const path = 'assets/' + name
    const url = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = reject
      reader.readAsDataURL(file)
    })
    const img = new Image()
    img.src = url
    await img.decode()
    pending.set(path, url)
    return (
      '![' +
      (file.name
        .replace(/\.[^.]+$/, '')
        .replace(/[\[\]\\|\r\n<>]/g, ' ')
        .trim() || '图片') +
      '](' +
      path +
      ')'
    )
  }
  async function flush(text) {
    for (const [path, url] of pending) {
      if (!text.includes(path)) continue
      const result = await app.callServerTool({
        name: 'save_markdown_image',
        arguments: { name: path.slice(7), data: url.split(',')[1] },
      })
      if (result.isError || result.content[0]?.text !== path) throw Error()
      pending.delete(path)
    }
  }
  function render(root) {
    for (const code of root.querySelectorAll('pre > code[class]')) {
      if ([...code.classList].some((c) => c.toLowerCase() === 'language-mermaid')) drawDiagram(code)
    }
    for (const el of root.querySelectorAll('.md-image')) picture(el)
  }
  return { prepare, flush, render }
}
