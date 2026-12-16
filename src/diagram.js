// This function is run inside the isolated renderer. Return a picture, never HTML for the editor.
function renderer() {
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true })
  window.onmessage = async (e) => {
    if (e.source !== parent || !e.ports[0]) return
    const { source, dark } = e.data
    const port = e.ports[0]
    try {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        suppressErrorRendering: true,
        maxTextSize: 40000,
        maxEdges: 500,
        theme: 'base',
        htmlLabels: false,
        fontFamily: '-apple-system, "PingFang SC", sans-serif',
        themeVariables: {
          darkMode: dark,
          background: dark ? '#1c1d20' : '#ffffff',
          fontSize: '15px',
          primaryColor: dark ? '#214a43' : '#e5f4ef',
          primaryTextColor: dark ? '#effffa' : '#143f37',
          primaryBorderColor: dark ? '#79cdb6' : '#348575',
          lineColor: dark ? '#9eb6c3' : '#586f80',
          secondaryColor: dark ? '#343452' : '#efeffa',
          tertiaryColor: dark ? '#29313d' : '#f5f7fa',
          edgeLabelBackground: dark ? '#1c1d20' : '#fff',
        },
        flowchart: { htmlLabels: false, curve: 'basis', padding: 12 },
      })
      const { svg } = await mermaid.render('jujubeDiagram', source)
      const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
      const root = doc.documentElement
      if (root.localName !== 'svg') throw Error()
      root.removeAttribute('style')
      const dims = root
        .getAttribute('viewBox')
        ?.trim()
        .split(/[\s,]+/)
        .map(Number)
      if (dims?.[2] > 0 && dims[3] > 0) {
        root.setAttribute('width', String(dims[2]))
        root.setAttribute('height', String(dims[3]))
      }
      port.postMessage(new XMLSerializer().serializeToString(root))
    } catch {
      port.postMessage(null)
    } finally {
      port.close()
    }
  }
}
let frameReady,
  queue = Promise.resolve()
const cache = new Map()
async function load() {
  const packed = document.getElementById('mermaidBundle').textContent.trim()
  const bytes = Uint8Array.from(atob(packed), (c) => c.charCodeAt(0))
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  const library = await new Response(stream).text()
  const frame = document.createElement('iframe')
  frame.sandbox = 'allow-scripts'
  frame.setAttribute('aria-hidden', 'true')
  frame.tabIndex = -1
  frame.style.cssText =
    'position:fixed;left:-10000px;top:0;width:960px;height:700px;border:0;pointer-events:none'
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      frame.remove()
      reject(Error('渲染器加载失败'))
    }, 8000)
    frame.onload = () => {
      clearTimeout(timer)
      resolve(frame)
    }
  })
  frame.srcdoc =
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:\"><body><script>" +
    library.replace(/<\/script/gi, '<\\/script') +
    '\n;(' +
    renderer.toString() +
    ')()</script>'
  document.body.append(frame)
  return ready
}
export function diagram(source, dark) {
  if (
    !source.trim() ||
    source.length > 40000 ||
    /^\s*---|%%\s*\{|^\s*click\s|<\s*(?:img|image|script|iframe|style)\b/im.test(source)
  )
    return Promise.resolve(null)
  const key = String(dark) + source
  if (cache.has(key)) return cache.get(key)
  const run = async () => {
    const frame = await (frameReady ??= load())
    const svg = await new Promise((resolve) => {
      const channel = new MessageChannel()
      const done = (result) => {
        clearTimeout(timer)
        channel.port1.close()
        resolve(result)
      }
      const timer = setTimeout(() => done(null), 12000)
      channel.port1.onmessage = (e) => done(e.data)
      frame.contentWindow.postMessage({ source, dark }, '*', [channel.port2])
    })
    return svg ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) : null
  }
  queue = queue.then(run).catch(() => null)
  if (cache.size >= 12) cache.delete(cache.keys().next().value)
  cache.set(key, queue)
  return queue
}
