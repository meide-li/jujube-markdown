import { chromium } from 'playwright'
import {
  readFileSync,
  mkdirSync,
  writeFileSync,
  existsSync,
  readdirSync,
  mkdtempSync,
  symlinkSync,
  rmSync,
} from 'node:fs'
import { strict as assert } from 'node:assert'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { OpenAIUiToolMetadataSchema } from '@openai/mcp-extensions'
const client = new Client({ name: 'test', version: '1.0' })
const root = process.env.PLUGIN_DIR || 'plugins/jujube-md'
await client.connect(new StdioClientTransport({ command: 'node', args: [root + '/server.cjs'] }))
const tool = (await client.listTools()).tools[0]
const meta = OpenAIUiToolMetadataSchema.parse(tool._meta['openai/ui'])
assert.deepEqual(meta.entrypoints, [{ type: 'file', extensions: ['.md', '.markdown'] }])
const uri = 'host-resource://demo',
  file = { resourceUri: uri, name: '试读.md' }
assert(!(await client.callTool({ name: tool.name, arguments: { file } })).isError)
const html = (await client.readResource({ uri: tool._meta.ui.resourceUri })).contents[0].text
mkdirSync('test-results', { recursive: true })
const temp = mkdtempSync(process.cwd() + '/test-results/images-')
const png = readFileSync('examples/代码高亮.png')
const opened = temp + '/试读.md'
const imageTool = (name, args) =>
  client.callTool({ name, arguments: args, _meta: { 'openai/resource': { path: opened } } })
console.log('PASS MCP handshake, file entrypoint, tool and resource')
const sample = readFileSync('examples/试读.md', 'utf8')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  writeFileSync(opened, 'test')
  writeFileSync(temp + '/代码高亮.png', png)
  writeFileSync(temp + '/示例 图片.png', png)
  symlinkSync(temp + '/代码高亮.png', temp + '/link.png')
  symlinkSync(temp, temp + '/alias')
  for (const path of [
    '../代码高亮.png',
    temp + '/代码高亮.png',
    'link.png',
    'alias/代码高亮.png',
    '试读.md',
    'https://example.invalid/abc.png',
  ])
    assert((await imageTool('read_markdown_image', { path })).isError)
  assert(
    (await client.callTool({ name: 'read_markdown_image', arguments: { path: '代码高亮.png' } })).isError,
  )
  const image = await imageTool('read_markdown_image', { path: './代码高亮.png' })
  assert.equal(image.content[0].type, 'image')
  console.log('PASS real MCP image scope, no traversal, no symlinks and no client-supplied root')
  const p = await browser.newPage({ viewport: { width: 704, height: 790 }, deviceScaleFactor: 1 })
  await p.exposeFunction('callImages', imageTool)
  p.setDefaultTimeout(4000)
  const errors = []
  p.on('pageerror', (err) => {
    console.log(err.message)
    errors.push(err)
  })
  p.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text().slice(0, 300))
  })
  const host = 'https://host.invalid/'
  // Give the test iframe a real origin boundary without making any network requests.
  await p.route(host, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>test</title>' }),
  )
  const boot = async (text, writable = true, theme = 'light', support = 'ok') => {
    await p.goto(host)
    await p.setContent(
      '<style>body{margin:0}iframe{width:100%;height:100%;border:0}</style><iframe></iframe>',
    )
    await p.evaluate(
      ({ text, uri, file, html, writable, theme, support }) => {
        const frame = document.querySelector('iframe')
        window.doc = { text, ver: 1, writes: 0, requests: [], draft: '已有草稿' }
        window.send = (method, params) =>
          frame.contentWindow.postMessage({ jsonrpc: '2.0', method, params }, '*')
        window.onmessage = (e) => {
          const { method, params, id } = e.data
          const result = (value) => e.source.postMessage({ jsonrpc: '2.0', id, result: value }, '*')
          if (method === 'ui/initialize')
            return result({
              protocolVersion: params.protocolVersion,
              hostInfo: { name: 'mock', version: '1' },
              hostCapabilities: {
                serverResources: {},
                message: { text: {} },
                experimental: {
                  'openai/resource': {},
                  ...(support === 'missing' ? {} : { 'openai/message': {} }),
                },
              },
              hostContext: { theme, displayMode: 'fullscreen' },
            })
          if (method === 'ui/notifications/initialized')
            return send('ui/notifications/tool-input', { arguments: { file } })
          if (method === 'ui/message') {
            doc.requests.push(params)
            if (support === 'reject') return result({ isError: true })
            if (params._meta?.['openai/message']?.send === false)
              doc.draft += '\n' + params.content.map((c) => c.text).join('\n')
            return result({})
          }
          if (method === 'tools/call') {
            if (support === 'noImage') return result({ isError: true, content: [] })
            return window.callImages(params.name, params.arguments).then(result)
          }
          if (method === 'resources/subscribe') return result({})
          if (method === 'resources/read')
            return result({
              contents: [
                { uri, text: doc.text, _meta: { 'openai/resource': { writable, etag: String(doc.ver) } } },
              ],
            })
          if (method === 'openai/resources/write') {
            if (params.ifMatch !== String(doc.ver) || params.uri !== uri || !writable)
              return result({ outcome: 'conflict', etag: String(doc.ver) })
            doc.writes++
            doc.text = params.text
            doc.ver++
            result({ outcome: 'saved', etag: String(doc.ver) })
          } else if (id !== undefined) result({})
        }
        frame.sandbox = 'allow-scripts allow-forms allow-modals'
        frame.srcdoc = html.replace(
          '<head>',
          `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; frame-src 'none'">`,
        )
      },
      { text, uri, file, html, writable, theme, support },
    )
    const f = p.frames()[1]
    await f
      .locator('article > *')
      .first()
      .waitFor()
      .catch(async (err) => {
        console.log(await f.locator('body').innerText())
        throw err
      })
    return f
  }
  let f = await boot(sample)
  const select = async (selector, text, last = false) =>
    f.locator(selector).evaluate(
      (el, [text, last]) => {
        const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        let node, range
        while ((node = w.nextNode())) {
          const i = last ? node.data.lastIndexOf(text) : node.data.indexOf(text)
          if (i < 0) continue
          range = document.createRange()
          range.setStart(node, i)
          range.setEnd(node, i + text.length)
          if (!last) break
        }
        if (!range) throw Error('missing selection')
        window.focus()
        getSelection().removeAllRanges()
        getSelection().addRange(range)
      },
      [text, last],
    )
  const text = () => p.evaluate(() => doc.text)
  const key = (key) => p.keyboard.press('Meta+' + key)
  const save = async () => {
    await key('s')
    await p.waitForFunction(() => doc.writes > 0)
  }
  assert.equal(await f.locator('article strong').count(), 2)
  assert.equal(await f.locator('td').count(), 6)
  await p.screenshot({ path: 'test-results/light.png', clip: { x: 0, y: 0, width: 704, height: 620 } })
  await p.setViewportSize({ width: 418, height: 815 })
  assert(await f.locator('article').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await p.screenshot({ path: 'test-results/narrow.png' })
  console.log('PASS presentation, narrow viewport')
  await select('article p:first-of-type', '出发时间')
  await key('b')
  await f.locator('article').getByText('出发时间', { exact: true }).waitFor()
  await save()
  assert.equal(await text(), sample.replace('出发时间', '**出发时间**'))
  await select('article p:first-of-type', '出发时间')
  await f.locator('#bold').click()
  assert.equal(await f.locator('strong').count(), 2)
  await key('z')
  assert.equal(await f.locator('strong').count(), 3)
  console.log('PASS rendered selection, save, remove and undo')
  await p.setViewportSize({ width: 710, height: 765 })
  f = await boot('测试 测试\r\n\r\n第二段\r\n')
  await select('article p:first-of-type', '测试', true)
  await key('b')
  await save()
  assert.equal(await text(), '测试 **测试**\r\n\r\n第二段\r\n')
  console.log('PASS repeated selection, CRLF')
  f = await boot('请注意：这是**重点。**后面还有字')
  assert.equal(await f.locator('strong').count(), 1)
  await select('article p', '注意：')
  await key('b')
  assert.equal(await f.locator('strong').count(), 2)
  await key('b')
  assert.equal(await f.locator('strong').count(), 1)
  console.log('PASS CJK punctuation and repeated toggle')
  f = await boot(sample)
  await select('tbody tr:first-child td:last-child', '末班车')
  await key('b')
  await save()
  assert.equal(await text(), sample.replace('末班车', '**末班车**'))
  console.log('PASS selected table cell only')
  f = await boot('简短的中文段落')
  await f.locator('#edit').click()
  await key('a')
  await key('b')
  await save()
  assert.equal(await text(), '**简短的中文段落**')
  await key('b')
  await f.locator('#save').click()
  await p.waitForFunction(() => doc.writes === 2)
  assert.equal(await text(), '简短的中文段落')
  console.log('PASS source editor keyboard, toolbar and toggle')
  await p.evaluate((uri) => {
    doc.text = '外部新内容'
    doc.ver++
    send('notifications/resources/updated', { uri })
  }, uri)
  await f
    .locator('.cm-line')
    .getByText('外部新内容')
    .or(f.locator('.cm-line', { hasText: '外部新内容' }))
    .first()
    .waitFor()
  await key('a')
  await key('b')
  await p.evaluate(() => {
    doc.text = '新的版本'
    doc.ver++
  })
  await f.locator('#save').click()
  await f.getByText(/未覆盖/).waitFor()
  assert.equal(await text(), '新的版本')
  assert((await f.locator('.cm-content').innerText()).includes('外部新内容'))
  console.log('PASS refresh and stale save rejected, draft retained')
  f = await boot(sample, false, 'dark')
  await p.screenshot({ path: 'test-results/dark.png' })
  assert(await f.locator('#edit').isDisabled())
  assert(await f.locator('#save').isDisabled())
  f = await boot('<script>alert(1)</script>\n\n![x](https://example.invalid/a.png)\n\n[bad](javascript:x)')
  assert.equal(await f.locator('article script,article img,article a').count(), 0)
  assert.deepEqual(errors, [])
  console.log('PASS read-only, dark theme, no remote image or executable HTML')
  f = await boot(sample)
  await f.locator('#live').click()
  await f.locator('.live-grid td').first().waitFor()
  await p.screenshot({ path: 'test-results/live.png' })
  const td = (r, c) => f.locator('.live-grid tr').nth(r).locator('td,th').nth(c)
  const cellInput = () => f.locator('#value')
  const action = (a) => f.locator('[data-action="' + a + '"]').click()
  await td(1, 2).click()
  await cellInput().fill('新条件 | 确认')
  await key('s')
  await p.waitForFunction(() => doc.writes === 1)
  assert.equal(
    await text(),
    sample.replace('周末的末班车会提前发车吗？', '新条件 \\| 确认'),
  )
  await td(1, 1).click()
  await action('addRow')
  assert.equal(await f.locator('.live-grid tr').count(), 4)
  await td(2, 0).click()
  await action('addCol')
  assert.equal(await f.locator('.live-grid th').count(), 4)
  await td(2, 1).click()
  await action('delCol')
  await td(2, 0).click()
  await action('delRow')
  assert.equal(await f.locator('.live-grid td').count(), 6)
  await td(1, 0).click()
  await cellInput().fill('第一格')
  await p.keyboard.press('Tab')
  assert.equal(await cellInput().inputValue(), '班次时间、站台位置')
  await f.locator('#cancel').click()
  await key('z')
  assert((await td(1, 0).innerText()).includes('公共交通'))
  console.log('PASS live table, escaped pipe, minimal edit, row/column, Tab and undo')
  f = await boot('# 一级\n\n## 二级\n\n正文内容\n\n### 三级\n\n~~~\n# 代码\n~~~')
  await f.locator('#toc').click()
  assert.equal(await f.locator('.entry').count(), 3)
  await f.locator('.entry button').first().click()
  assert(!(await f.getByRole('button', { name: '三级', exact: true }).isVisible()))
  await f.locator('.entry button').first().click()
  await f.getByRole('button', { name: '三级', exact: true }).click()
  await key('f')
  await f.locator('#query').fill('级')
  assert.equal(await f.locator('#count').textContent(), '1 / 3')
  await p.keyboard.press('Enter')
  assert.equal(await f.locator('#count').textContent(), '2 / 3')
  await p.keyboard.press('Escape')
  console.log('PASS nested outline, fenced heading ignored, search navigation')
  f = await boot('这是测试文本')
  await select('article p', '测试')
  await f.locator('[data-fmt=i]').click()
  assert.equal(await f.locator('article em').innerText(), '测试')
  await key('z')
  await select('article p', '测试')
  await key('u')
  assert.equal(await f.locator('article u').innerText(), '测试')
  await key('z')
  await select('article p', '测试')
  await key('e')
  assert.equal(await f.locator('article code').innerText(), '测试')
  await key('z')
  await f.locator('#live').click()
  await key('a')
  await key('2')
  await f.locator('.live-title.h2').waitFor()
  await f.locator('#edit').click()
  assert.equal(await f.locator('.cm-content').innerText(), '## 这是测试文本')
  await f.locator('#read').click()
  assert.equal(await f.locator('article h2').innerText(), '这是测试文本')
  console.log('PASS floating formats, underline, code, heading and three modes')
  f = await boot('第一段\n\n**重要** 内容 [文档](abc)\n\n末段')
  await f.locator('#live').click()
  assert.equal(await f.locator('.cm-line').nth(2).innerText(), '重要 内容 文档')
  await p.keyboard.insertText('新增')
  await save()
  assert.equal(await text(), '新增第一段\n\n**重要** 内容 [文档](abc)\n\n末段')
  await key('f')
  await f.locator('#query').fill('末段')
  await p.keyboard.press('Escape')
  await key('b')
  await f.locator('#read').click()
  assert.equal(await f.locator('article strong').last().textContent(), '末段')
  console.log('PASS inline rendering, retained link syntax and live search')
  assert.deepEqual(errors, [])
  f = await boot('地址')
  await select('article p', '地址')
  await p.keyboard.press('Control+Shift+k')
  await p.keyboard.insertText('https://example.com')
  await save()
  assert.equal(await text(), '[地址](https://example.com)')
  await f.locator('#read').click()
  assert.equal(await f.locator('article a').getAttribute('href'), 'https://example.com')
  f = await boot('首段')
  await f.locator('#more').click()
  await f.locator('[data-fmt=table]').click()
  await f.locator('.live-grid th').first().waitFor()
  await td(1, 1).click()
  await cellInput().fill('尚未保存')
  await p.evaluate((uri) => {
    doc.ver++
    doc.text = '另一个版本'
    send('notifications/resources/updated', { uri })
  }, uri)
  await f.getByText(/未覆盖/).waitFor()
  assert.equal(await cellInput().inputValue(), '尚未保存')
  await key('s')
  assert.equal(await text(), '另一个版本')
  console.log('PASS alternate shortcut, link edit, insert table and conflict with cell draft')
  const long = Array.from({ length: 70 }, (_, i) => '第 ' + i + ' 段内容').join('\n\n')
  const update = async (s) =>
    p.evaluate(
      ({ uri, s }) => {
        doc.ver++
        doc.text = s
        send('notifications/resources/updated', { uri })
      },
      { uri, s },
    )
  f = await boot(long)
  await f.locator('#preview').evaluate((el) => (el.scrollTop = 880))
  await update(long + '\n\n外部更新')
  await f.locator('article').getByText('外部更新').waitFor()
  assert.equal(await f.locator('#preview').evaluate((el) => el.scrollTop), 880)
  const para = f
    .locator('article p')
    .getByText('第 20 段内容', { exact: true })
    .or(f.locator('article p', { hasText: /^第 20 段内容$/ }))
    .first()
  const y = (await para.boundingBox()).y
  await update('前面新插入的内容\n\n' + long)
  await f.locator('article').getByText('前面新插入的内容').waitFor()
  assert(Math.abs((await para.boundingBox()).y - y) < 2, 'reading scroll with prepend')
  await update(long)
  await f.locator('article').getByText('前面新插入的内容').waitFor({ state: 'detached' })
  await f.locator('#live').click()
  await f.locator('.cm-scroller').evaluate((el) => (el.scrollTop = 1070))
  await update(long + '\n\n另一次更新')
  await f.locator('article').getByText('另一次更新').waitFor({ state: 'attached' })
  await f.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  assert(Math.abs((await f.locator('.cm-scroller').evaluate((el) => el.scrollTop)) - 1070) < 5, 'live scroll')
  await update('顶部插入测试\n\n' + long + '\n\n另一次更新')
  await f.locator('article').getByText('顶部插入测试').waitFor({ state: 'attached' })
  await f.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  const scroll = await f.locator('.cm-scroller').evaluate((el) => el.scrollTop)
  assert(Math.abs(scroll - 1126) < 5, 'live prepend position ' + scroll)
  console.log('PASS retained scroll in reading and live editor after updates')
  f = await boot(sample)
  await select('article p:first-of-type', '出发时间')
  await f.locator('#bar').waitFor()
  await p.screenshot({ path: 'test-results/selection.png', clip: { x: 0, y: 0, width: 710, height: 630 } })
  await f.locator('#live').click()
  await td(1, 1).click()
  await p.mouse.move(20, 10)
  await p.screenshot({ path: 'test-results/cells.png' })
  await f.locator('#cancel').click()
  await p.setViewportSize({ width: 365, height: 760 })
  assert(
    await f.locator('.cm-scroller').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    'live overflow',
  )
  await p.screenshot({ path: 'test-results/slim.png' })
  console.log('PASS narrow live view')
  await p.setViewportSize({ width: 704, height: 760 })
  f = await boot('左 | 右\n:--- | ---:\n甲 | 乙')
  await f.locator('article td').last().dblclick()
  await cellInput().waitFor()
  assert.equal(await cellInput().inputValue(), '乙')
  await cellInput().fill('改')
  await save()
  assert.equal(await text(), '左 | 右\n:--- | ---:\n甲 | 改')
  console.log('PASS double-click from reading, pipe-less outer edges and alignment preserved')
  f = await boot('只读文档', false)
  await f.locator('#preview').focus()
  await p.keyboard.press('Control+Shift+f')
  await f.locator('#query').fill('文档')
  assert.equal(await f.locator('#count').innerText(), '1 / 1')
  await f.locator('#closeFind').click()
  await select('article p', '文档')
  await key('b')
  assert(await f.locator('#save').isDisabled())
  assert(await f.locator('#bold').isHidden())
  console.log('PASS read-only search and edit protections')
  await f.locator('#toChat').waitFor()
  assert(await f.locator('#bold').isHidden())
  await f.locator('#toChat').click()
  await f.getByText('已添加到当前对话草稿').waitFor()
  assert.equal(await p.evaluate(() => doc.requests.length), 1)
  console.log('PASS read-only selections can be quoted without writing')
  const requests = () => p.evaluate(() => doc.requests)
  const assertDraft = async (n) => {
    await p.waitForFunction((n) => doc.requests.length === n, n, { timeout: 2000 })
    const messages = await requests()
    for (const m of messages) {
      assert.deepEqual(m._meta, { 'openai/message': { target: 'active', send: false } })
      assert.equal(m.role, 'user')
      assert(m.content[0]._meta['openai/title'].includes('试读.md'))
    }
    assert.equal(await p.evaluate(() => doc.writes), 0)
    return messages.at(-1).content
  }
  f = await boot('第一处重复文字\n\n第二处重复文字 **重点**\n\n不要附带这段')
  await select('article p:nth-child(2)', '重复文字')
  await f.locator('#toChat').click()
  const quote = (await assertDraft(1))[0]
  assert.equal(quote.text, '试读.md · 第 3 行\n> 重复文字')
  await select('article p:nth-child(2)', '重点')
  await f.locator('#askEdit').click()
  assert.equal(await f.locator('#excerpt').innerText(), '重点')
  assert(await f.locator('#draftAdd').isDisabled())
  await f.locator('#instruction').fill('缩短一些')
  await p.keyboard.press('Enter')
  assert.equal((await requests()).length, 1)
  await f.locator('#draftAdd').click()
  const edit = await assertDraft(2)
  assert.equal(edit[0].text, '试读.md · 第 3 行\n> 重点')
  assert(edit[1].text.includes('缩短一些'))
  assert((await p.evaluate(() => doc.draft)).startsWith('已有草稿\n试读.md · 第 3 行\n> 重复文字'))
  assert(!(await p.evaluate(() => doc.draft)).includes('不要附带'))
  console.log('PASS append two quotes, exact line, title, editable requirement, no send or file write')
  f = await boot(sample)
  await select('tbody tr:first-child td:last-child', '末班车')
  await f.locator('#askEdit').click()
  await f.locator('#instruction').fill('把这段话改得更简洁，保留技术细节。')
  await p.screenshot({ path: 'test-results/ask.png' })
  await p.keyboard.press('Escape')
  assert.equal((await requests()).length, 0)
  await select('tbody tr:first-child td:last-child', '末班车')
  await f.locator('#toChat').click()
  assert.equal((await assertDraft(1))[0].text, '试读.md · 第 9 行\n> 末班车')
  console.log('PASS table cell quote and cancellation')
  for (const mode of ['edit', 'live']) {
    f = await boot('修改前')
    await f.locator('#' + mode).click()
    await key('a')
    await p.keyboard.insertText('段落甲\n段落乙')
    await key('a')
    await f.locator('#toChat').click()
    assert.equal((await assertDraft(1))[0].text, '试读.md · 第 1–2 行 · 未保存的草稿\n> 段落甲\n> 段落乙')
    assert.equal(await text(), '修改前')
    assert(await f.locator('#save').isEnabled())
  }
  console.log('PASS source and live multiline drafts remain unsaved')
  for (const support of ['missing', 'reject']) {
    f = await boot('测试回退', true, 'light', support)
    await select('article p', '测试回退')
    await f.locator('#askEdit').click()
    await f.locator('#instruction').fill('保留原意')
    await f.locator('#draftAdd').click()
    await f.locator('#manual').waitFor()
    assert((await f.locator('#manual').inputValue()).includes('保留原意'))
    assert.equal((await requests()).length, support === 'missing' ? 0 : 1)
    assert.equal(await p.evaluate(() => doc.draft), '已有草稿')
    await f.locator('#draftCancel').click()
  }
  console.log('PASS missing capability and host rejection preserve manual copy without retry')
  f = await boot('查看[文档](https://example.invalid/private)说明')
  await f.locator('#live').click()
  await key('a')
  await f.locator('#toChat').click()
  const linkQuote = (await assertDraft(1))[0].text
  assert.equal(linkQuote, '试读.md · 第 1 行\n> 查看文档说明')
  console.log('PASS live quote excludes Markdown link destinations')
  f = await boot('旧文选区')
  await select('article p', '旧文')
  await f.locator('#askEdit').click()
  await f.locator('#instruction').fill('请修改')
  await update('外部内容')
  await f.locator('article').getByText('外部内容').waitFor()
  await f.locator('#draftAdd').click()
  await f.locator('#manual').waitFor()
  assert.equal((await requests()).length, 0)
  console.log('PASS stale selection after external edit never submitted')
  const stage = async (selector, phrase, comment, last = false) => {
    await select(selector, phrase, last)
    await f.locator('#askEdit').click()
    assert(await f.locator('#stage').isDisabled())
    await f.locator('#instruction').fill(comment)
    await f.locator('#stage').click()
  }
  f = await boot(sample)
  await stage('article p:first-of-type', '出发时间', '这里补一个具体的例子。')
  await stage('tbody tr:first-child td:last-child', '末班车会提前发车吗？', '补充周末发车时间。')
  assert.equal((await requests()).length, 0)
  await f.locator('#markers button').nth(1).waitFor()
  assert.equal(await f.evaluate(() => CSS.highlights.get('notes')?.size), 2)
  await f.locator('#find').click()
  await f.locator('#query').fill('常量')
  await f.locator('#closeFind').click()
  assert.equal(await f.evaluate(() => CSS.highlights.get('notes')?.size), 2)
  await f.locator('#draftNotice').waitFor({ state: 'hidden', timeout: 4500 })
  await p.mouse.move(0, 0)
  await p.screenshot({ path: 'test-results/notes.png' })
  await f.locator('#markers button').nth(1).click()
  assert.equal(await f.evaluate(() => document.activeElement.getAttribute('aria-label')), '批注 2')
  await f.locator('#reviewList textarea').last().fill('补上发车时间，保留问句。')
  await p.mouse.move(0, 0)
  await p.screenshot({ path: 'test-results/review.png' })
  await f.locator('#continue').click()
  await stage('article p:nth-of-type(2)', '两个容易忽略的细节', '多余意见')
  await f.locator('#notes').click()
  await f.locator('#reviewList button').last().click()
  assert.equal(await f.locator('#reviewList textarea').count(), 2)
  await f.locator('#batch').click()
  const parts = await assertDraft(1)
  assert.equal(parts.length, 2)
  assert.equal(parts[0].text, '试读.md · 第 3 行\n> 出发时间\n\n我的批注\n这里补一个具体的例子。')
  assert.equal(
    parts[1].text,
    '试读.md · 第 9 行\n> 末班车会提前发车吗？\n\n我的批注\n补上发车时间，保留问句。',
  )
  assert((await p.evaluate(() => doc.draft)).startsWith('已有草稿\n'))
  await f.locator('#notes').waitFor({ state: 'hidden' })
  await f.locator('#markers button').first().waitFor({ state: 'detached' })
  assert.equal(await text(), sample)
  console.log('PASS review multiple quotes, highlights and search, revise/remove, one draft with no writes')
  f = await boot('重复文字和重复文字')
  await stage('article p', '重复文字', '最后一次', true)
  await f.locator('#edit').click()
  await f.locator('#read').click()
  await f.locator('#markers button').waitFor()
  assert.equal(await f.evaluate(() => [...CSS.highlights.get('notes')][0].startOffset), 5)
  await f.locator('#notes').click()
  await update('外部更新')
  await f.locator('#reviewList .stale').waitFor()
  assert(await f.locator('#batch').isDisabled())
  assert.equal(await f.locator('#reviewList textarea').inputValue(), '最后一次')
  assert.equal((await requests()).length, 0)
  console.log('PASS repeated quote restored after mode switch and stale batch blocked')
  await p.setViewportSize({ width: 365, height: 760 })
  f = await boot('只读文本', false, 'dark', 'reject')
  await stage('article p', '只读', '保留这句')
  assert(await f.locator('header').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await f.locator('#notes').click()
  await f.locator('#batch').click()
  await f.locator('#manual').waitFor()
  assert((await f.locator('#manual').inputValue()).includes('保留这句'))
  await f.locator('#draftCancel').click()
  await f.locator('#notes').click()
  assert.equal(await f.locator('#reviewList textarea').inputValue(), '保留这句')
  await f.locator('#reviewList button').click()
  assert(await f.locator('#notes').isHidden())
  await assertDraft(1)
  console.log('PASS narrow read-only batch, rejected draft retained, manual fallback and discard')
  await p.setViewportSize({ width: 704, height: 760 })
  f = await boot(
    '# 第一节\n\n## 子节\n\n' + '内容\n\n'.repeat(30) + '## 结束\n\n' + '内容\n\n'.repeat(30),
    false,
  )
  await f.locator('#toc').click()
  await f
    .locator('article h2')
    .last()
    .evaluate((el) => el.scrollIntoView())
  const active = f.locator('#outline [aria-current]')
  await f.locator('#outline [aria-current][title="结束"]').waitFor()
  await f.getByText('全部折叠').click()
  assert.equal(await active.innerText(), '第一节')
  await f.getByText('全部展开').click()
  assert.equal(await active.innerText(), '结束')
  await f.locator('#more').click()
  await f.locator('#larger').click()
  const size = () => f.locator('article').evaluate((el) => getComputedStyle(el).fontSize)
  assert.equal(await size(), '16px')
  for (const [id, expected] of [
    ['larger', '32px'],
    ['smaller', '10px'],
  ]) {
    await f.locator('#' + id).evaluate((el) => {
      for (let i = 0; i < 25; i++) el.click()
    })
    assert.equal(await size(), expected)
    assert(await f.locator('#' + id).isDisabled())
  }
  await f.locator('#resetSize').click()
  assert.equal(await size(), '15px')
  assert.equal(await p.evaluate(() => doc.writes), 0)
  console.log('PASS outline follows scroll across collapse and expand, read-only font size bounds and reset')
  f = await boot('值得讨论的文字')
  for (const mode of ['edit', 'live']) {
    await f.locator('#' + mode).click()
    await key('a')
    await f.locator('#askEdit').click()
    await f.locator('#instruction').fill(mode + ' 模式意见')
    await f.locator('#stage').click()
  }
  await f.locator('#read').click()
  await f.locator('#markers button').nth(1).waitFor()
  const tops = await f
    .locator('#markers button')
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top))
  assert(tops[1] - tops[0] >= 20)
  await f.locator('#notes').click()
  await f.locator('#reviewList textarea').last().fill('  ')
  assert(await f.locator('#batch').isDisabled())
  await f.locator('#reviewList textarea').last().fill('即时意见')
  await f.locator('#batch').click()
  const combo = await assertDraft(1)
  assert.equal(combo.length, 2)
  assert(combo[0].text.includes('edit 模式意见') && combo[1].text.includes('即时意见'))
  console.log('PASS source and live review, overlapping markers and blank comment guard')
  const demo = readFileSync('examples/图文试读.md', 'utf8')
  const network = []
  p.on('request', (req) => {
    if (/^https?:/.test(req.url()) && req.url() !== host) network.push(req.url())
  })
  f = await boot(demo)
  const cards = f.locator('article .visual')
  await cards.nth(1).waitFor({ timeout: 12000 })
  await f.locator('article .picture img').waitFor()
  await p.screenshot({ path: 'test-results/diagrams.png' })
  const card = cards.first()
  const chart = card.locator('.visual-stage img')
  const svg = decodeURIComponent((await chart.getAttribute('src')).split(',')[1])
  assert(svg.includes('收到稿件'))
  const top = () =>
    f
      .locator('article h3')
      .first()
      .evaluate((el) => el.getBoundingClientRect().top)
  const before = await top()
  await card.locator('[aria-label="放大"]').click()
  assert.equal(await top(), before)
  const bounds = await chart.boundingBox()
  const at = bounds.x + bounds.width / 2
  await p.mouse.move(at, bounds.y + 70)
  await p.mouse.down()
  await p.mouse.move(at + 30, bounds.y + 70)
  await p.mouse.up()
  assert((await chart.boundingBox()).x > bounds.x + 15)
  await card.locator('[aria-label="适应窗口"]').click()
  await card.getByText('源码', { exact: true }).click()
  assert((await card.locator('pre').innerText()).includes('flowchart LR'))
  await card.getByText('图形', { exact: true }).click()
  await card.getByText('展开').click()
  await f.locator('#zoom img').waitFor()
  await p.keyboard.press('Escape')
  assert(await f.locator('#zoom').isHidden())
  await f.locator('.picture').click()
  await f.locator('#zoom [aria-label="放大"]').click()
  assert.equal(await f.locator('#zoom [aria-label="适应窗口"]').innerText(), '125%')
  await f.locator('#zoom [aria-label="关闭大图"]').click()
  await f.locator('#edit').click()
  assert((await f.locator('.cm-content').innerText()).includes('flowchart LR'))
  await f.locator('#read').click()
  await f.locator('article .visual').nth(1).waitFor()
  assert.equal(await text(), demo)
  assert(await f.locator('#save').isDisabled())
  console.log('PASS offline flowchart and sequence, pan, zoom, source switching, real relative PNG and modal')
  await p.setViewportSize({ width: 365, height: 760 })
  f = await boot(demo, false, 'dark')
  await f.locator('article .visual').nth(1).waitFor({ timeout: 12000 })
  assert(await f.locator('article').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await p.screenshot({ path: 'test-results/graphs-dark.png' })
  await f.locator('#more').click()
  assert(await f.locator('#insertPicture').isHidden())
  await p.setViewportSize({ width: 704, height: 760 })
  const fence = String.fromCharCode(96).repeat(3)
  f = await boot(
    fence +
      'mermaid\nflowchart LR\nA -->\n' +
      fence +
      '\n\n' +
      fence +
      'mermaid\nflowchart LR\nclick A "https://example.invalid"\n' +
      fence +
      '\n\n![图片](missing.png)\n\n![远程](https://example.invalid/image.jpg)\n\n![含空格](<示例 图片.png>)',
  )
  await f.locator('.media-error').nth(3).waitFor({ timeout: 12000 })
  await f.locator('.picture img').waitFor()
  assert.equal(await f.locator('pre:visible').count(), 2)
  assert.deepEqual(network, [])
  console.log(
    'PASS read-only, narrow dark diagrams, failed syntax fallback, spaces, missing and external images',
  )
  f = await boot('示例文档')
  await f.locator('#live').click()
  await p.keyboard.press('End')
  const paste = async () =>
    f.locator('.cm-content').evaluate((el, data) => {
      const items = new DataTransfer()
      items.items.add(
        new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], '测试截图.png', {
          type: 'image/png',
        }),
      )
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: items, bubbles: true, cancelable: true }))
    }, png.toString('base64'))
  await paste()
  await f.locator('.live-picture img').waitFor()
  assert(!existsSync(temp + '/assets'))
  await key('z')
  await f.locator('.live-picture img').waitFor({ state: 'detached' })
  assert(await f.locator('#save').isDisabled())
  await paste()
  await f.locator('.live-picture img').waitFor()
  await f.locator('#read').click()
  await f.locator('article .picture img').waitFor()
  assert(!existsSync(temp + '/assets'))
  await f.locator('#save').click()
  await p.waitForFunction(() => doc.writes === 1, null, { timeout: 6000 })
  const saved = await text()
  const asset = saved.match(/!\[测试截图\]\((assets\/jujube-[a-f0-9]{32}\.png)\)/)?.[1]
  assert(asset)
  assert.equal(readdirSync(temp + '/assets').length, 1)
  assert(png.equals(readFileSync(temp + '/' + asset)))
  f = await boot(saved)
  await f.locator('.picture img').waitFor()
  console.log('PASS clipboard image, undo, preview before save, deferred asset, byte-for-byte reopen')
  f = await boot('失败保留草稿', true, 'light', 'noImage')
  await f.locator('#edit').click()
  await p.keyboard.press('End')
  await f.locator('#more').click()
  await f.locator('#filePicker').setInputFiles('examples/代码高亮.png')
  await f.locator('#save:enabled').click()
  await f.getByText(/图片保存失败/).waitFor()
  assert.equal(await p.evaluate(() => doc.writes), 0)
  assert(await f.locator('#save').isEnabled())
  assert((await f.locator('.cm-content').innerText()).includes('assets/jujube-'))
  console.log('PASS picker and image write rejection leave Markdown unchanged and recoverable')
  // Scroll with the caret still on line 1. Wait for actual diagram/image decoding
  // before checking position so a temporary source placeholder can't pass the test.
  const settleLayout = () =>
    f.evaluate(
      () =>
        new Promise((resolve) => {
          let frames = 0
          const check = () => (++frames >= 5 ? resolve() : requestAnimationFrame(check))
          requestAnimationFrame(check)
        }),
    )
  const mediaReady = async () => {
    await f.locator('article .visual-stage img').nth(1).waitFor({ timeout: 12000 })
    await f.locator('article .picture img').waitFor()
    await settleLayout()
  }
  const fits = async (selector) =>
    assert(
      await f
        .locator(selector)
        .evaluateAll((els) => els.length && els.every((el) => el.scrollWidth <= el.clientWidth + 1)),
      selector + ' spills horizontally',
    )
  const marker = () => f.locator('.cm-line').filter({ hasText: '批注示例' })
  const markerInReader = () => f.locator('article h3').filter({ hasText: '批注示例' })
  const offset = (loc) =>
    loc.evaluate(
      (el) =>
        el.getBoundingClientRect().top - el.closest('#preview,.cm-scroller').getBoundingClientRect().top,
    )
  await p.setViewportSize({ width: 365, height: 630 })
  f = await boot(demo)
  await mediaReady()
  await f.locator('#live').click()
  await f.locator('.live-picture img').waitFor()
  await settleLayout()
  await marker().evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await settleLayout()
  const yBefore = await offset(marker())
  assert(yBefore >= 0 && yBefore < 150)
  await f.locator('#read').click()
  await mediaReady()
  const yAfter = await offset(markerInReader())
  assert(Math.abs(yAfter - yBefore) < 55, 'demo viewport shifted by ' + (yAfter - yBefore))
  await fits('article, .picture, .visual-tools, #preview')
  await p.mouse.move(1, 1)
  await p.screenshot({ path: 'test-results/reading-position.png' })
  await f.locator('#edit').click()
  await settleLayout()
  assert((await offset(marker())) > 0 && (await offset(marker())) < 500)
  await f.locator('#live').click()
  await f.locator('.live-picture img').waitFor()
  await settleLayout()
  assert(Math.abs((await offset(marker())) - yBefore) < 55)
  assert.equal(await p.evaluate(() => doc.writes), 0)
  console.log('PASS demo scroll at 批注示例 across live, reading and source after diagrams and image settle')

  const longDemo = demo + '\n\n' + '后续内容\n\n'.repeat(48)
  f = await boot(longDemo)
  await mediaReady()
  await markerInReader().evaluate((el) => el.scrollIntoView({ block: 'start' }))
  for (const name of ['live', 'edit', 'read']) {
    await f.locator('#' + name).click()
    if (name === 'read') await mediaReady()
    else await settleLayout()
    const delta = await offset(name === 'read' ? markerInReader() : marker())
    assert(Math.abs(delta) < 45, name + ' lost mid-document heading ' + delta)
  }
  assert.equal(await text(), longDemo)
  console.log('PASS same heading near viewport top with content below, independent of bottom pinning')

  await p.setViewportSize({ width: 320, height: 765 })
  f = await boot(sample)
  for (const width of [245, 280, 320, 365, 418]) {
    await p.setViewportSize({ width, height: 765 })
    await settleLayout()
    await fits('html, header, #preview, article, .grid, td')
  }
  await p.setViewportSize({ width: 320, height: 765 })
  await f.locator('#live').click()
  await f.locator('.live-grid td').first().waitFor()
  await fits('.cm-scroller, .live-grid, .live-grid .grid')
  await td(1, 2).click()
  await fits('#cell')
  await f.locator('#cancel').click()
  assert.equal(await text(), sample)
  console.log('PASS narrow sample tables show all three columns and remain editable')

  const program = '    const value = "' + 'A'.repeat(160) + '"\n\treturn value\n'
  const layoutDoc =
    '10000. 长列表说明内容' +
    '有序列表中有较长的内容需要换行。\n       - 嵌套项\n\n' +
    fence +
    'js\n' +
    program +
    fence +
    '\n\n' +
    'https://example.invalid/' +
    'abc'.repeat(75) +
    '\n\n|甲|乙|丙|丁|戊|\n|---|---|---|---|---|\n|1|2|3|4|5|\n'
  f = await boot(layoutDoc)
  const pre = f.locator('article pre')
  assert.equal(await pre.locator('code').textContent(), program)
  assert.equal(await pre.getAttribute('data-language'), 'js')
  await fits('article, article pre, article pre code, #preview')
  assert(await f.locator('article ol').evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft) > 45))
  assert(
    await f.locator('.grid').evaluate((el) => {
      el.scrollLeft = el.scrollWidth
      return (
        el.scrollLeft > 0 &&
        el.querySelector('td:last-child').getBoundingClientRect().right <=
          el.getBoundingClientRect().right + 1
      )
    }),
  )
  await p.screenshot({ path: 'test-results/wrapped-code.png' })
  for (const id of ['live', 'edit']) {
    await f.locator('#' + id).click()
    await settleLayout()
    assert.equal(await f.locator('.cm-line.code-row').count(), 4)
    await fits('.cm-scroller, .cm-content, .cm-line.code-row')
    if (id === 'live') {
      assert(
        await f
          .locator('.live-item')
          .first()
          .evaluate((el) => parseFloat(getComputedStyle(el).textIndent) < 0),
      )
      assert(await f.locator('.live-grid .grid').evaluate((el) => el.scrollWidth > el.clientWidth))
    }
  }
  await f.locator('#read').click()
  assert.equal(await pre.locator('code').textContent(), program)
  assert.equal(await text(), layoutDoc)
  assert(await f.locator('#save').isDisabled())
  console.log('PASS long code, indentation, nested lists, URL wrapping and local scroll of wide tables')

  const body = Array.from({ length: 35 }, (_, i) => 'const line' + i + ' = ' + i).join('\n')
  f = await boot('开头\n\n' + fence + 'js\n' + body + '\n' + fence + '\n\n' + '结尾段落\n\n'.repeat(22))
  await f.locator('#edit').click()
  await settleLayout()
  const row17 = f.locator('.cm-line').filter({ hasText: 'line17 ' })
  await row17.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await settleLayout()
  await f.locator('#read').click()
  await settleLayout()
  const rowOffset = await f.locator('article pre code').evaluate((el) => {
    const r = document.createRange(),
      i = el.textContent.indexOf('line17 ')
    r.setStart(el.firstChild, i)
    r.setEnd(el.firstChild, i + 6)
    return r.getBoundingClientRect().top - el.closest('#preview').getBoundingClientRect().top
  })
  assert(Math.abs(rowOffset) < 48, 'lost line in fenced code ' + rowOffset)
  await f.locator('#live').click()
  await settleLayout()
  assert(Math.abs(await offset(row17)) < 48)
  assert.equal(await p.evaluate(() => doc.writes), 0)
  console.log('PASS scrolling mid-fence preserves code line without editing or network access')
  f = await boot('不动首段\n\n第二段')
  await f.locator('#edit').click()
  await settleLayout()
  await p.keyboard.press('ArrowDown')
  await p.keyboard.press('ArrowDown')
  await p.keyboard.press('End')
  await f.locator('#read').click()
  await f.locator('#edit').click()
  await settleLayout()
  await p.keyboard.insertText('！')
  await f.locator('#read').click()
  assert.equal(await f.locator('article p').last().innerText(), '第二段！')
  assert.equal(await text(), '不动首段\n\n第二段')
  assert.deepEqual(network, [])
  console.log('PASS round-trip preview keeps a visible mid-document caret and the edit stays unsaved')
  // Same code as the light-theme reference. Color overlays must preserve the text
  // node used by cross-token search, quotation, selection anchors and scrolling.
  const tick = String.fromCharCode(96)
  const typescript =
    '// Greet a user by name\nconst greet = (name: string) => {\n  return ' +
    tick +
    'Hello, $' +
    '{name}!' +
    tick +
    ';\n};'
  const colored = (lang, code) => fence + lang + '\n' + code + '\n' + fence
  const colorDoc = [
    colored('ts', typescript),
    colored(
      'python',
      'def inspect_service(name: str):\n    # Check the registered name\n    return name == "search"',
    ),
    colored('cpp', '// Check call site\nbool is_active(int count) {\n    return count > 0;\n}'),
  ].join('\n\n')
  const tokenText = () =>
    f.evaluate(() =>
      Object.fromEntries(
        [...CSS.highlights]
          .filter(([k]) => k.startsWith('syn-'))
          .map(([k, layer]) => [
            k,
            [...layer].map((r) => r.startContainer.data.slice(r.startOffset, r.endOffset)),
          ]),
      ),
    )
  await p.setViewportSize({ width: 574, height: 660 })
  for (const theme of ['light', 'dark']) {
    f = await boot(colorDoc, true, theme)
    const tokens = await tokenText()
    for (const [key, value] of [
      ['keyword', 'const'],
      ['name', 'greet'],
      ['name', 'string'],
      ['param', 'name'],
      ['comment', '// Greet a user by name'],
      ['string', tick + 'Hello, $' + '{name}!' + tick],
      ['name', 'inspect_service'],
      ['name', 'is_active'],
      ['value', '0'],
    ]) {
      assert(tokens['syn-' + key]?.includes(value), value + ' color in ' + theme)
    }
    assert.equal(await f.locator('pre code').first().textContent(), typescript + '\n')
    await p.mouse.move(0, 0)
    await p.screenshot({
      path: 'test-results/syntax-' + theme + '.png',
      clip: { x: 0, y: 0, width: 574, height: 625 },
    })
    const colors = await f.evaluate(() => {
      const code = document.querySelector('pre code')
      return [...CSS.highlights.keys()].map((k) => [
        k,
        getComputedStyle(code, '::highlight(' + k + ')').color,
      ])
    })
    assert.equal(new Set(colors.map(([, color]) => color)).size, 7)
    for (const mode of ['live', 'edit']) {
      await f.locator('#' + mode).click()
      await settleLayout()
      const keyword = f.locator('.code-row .syn-keyword').first()
      assert.equal(await keyword.textContent(), 'const')
      assert.equal(
        await keyword.evaluate((el) => getComputedStyle(el).color),
        Object.fromEntries(colors)['syn-keyword'],
      )
      assert.equal(await f.locator('.code-row .syn-param').first().textContent(), 'name')
      assert.equal(
        await f.locator('.code-row .syn-string').first().textContent(),
        tick + 'Hello, $' + '{name}!' + tick,
      )
      await fits('.cm-scroller, .cm-content, .cm-line.code-row')
    }
    await f.locator('#read').click()
    assert.deepEqual(await tokenText(), tokens)
    assert.equal(await text(), colorDoc)
    assert(await f.locator('#save').isDisabled())
  }
  console.log(
    'PASS syntax colors match across all modes in light and dark, including typed parameters and templates',
  )
  await f.locator('#find').click()
  await f.locator('#query').fill('const greet = (name')
  assert.equal(await f.locator('#count').innerText(), '1 / 1')
  await f.locator('#closeFind').click()
  await select('article pre:first-child code', 'const greet = (name: string)')
  await f.locator('#toChat').click()
  const codeDraft = await assertDraft(1)
  assert(codeDraft[0].text.includes('> const greet = (name: string)'))
  assert((await tokenText())['syn-keyword'].includes('const'))
  console.log('PASS cross-token search and quoting leave the original code and syntax colors intact')
  await p.setViewportSize({ width: 320, height: 735 })
  const rawCode = 'const html = "<img src=x onerror=alert(1)>";'
  const unknown = colored('unknown', typescript)
  f = await boot(
    [colored('JS', rawCode), colored('sql', 'SELECT count(*) FROM tab WHERE id = 5'), unknown].join('\n\n'),
  )
  const mixed = await tokenText()
  assert(mixed['syn-keyword'].includes('SELECT'))
  assert.equal(mixed['syn-keyword'].filter((word) => word === 'const').length, 1)
  assert.equal(await f.locator('pre img,pre script').count(), 0)
  assert.equal(await f.locator('pre code').first().textContent(), rawCode + '\n')
  await fits('article,article pre,article pre code')
  await f.locator('#edit').click()
  await key('a')
  await p.keyboard.insertText(colored('ts', 'let value = 42'))
  await f.locator('.code-row .syn-value', { hasText: '42' }).waitFor()
  await f.locator('#read').click()
  assert.deepEqual((await tokenText())['syn-keyword'], ['let'])
  assert.deepEqual((await tokenText())['syn-value'], ['42'])
  assert.equal(await p.evaluate(() => doc.writes), 0)
  assert.deepEqual(network, [])
  console.log('PASS narrow code, literal HTML, unknown fence fallback and incremental recoloring after edits')
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  await client.close()
  rmSync(temp, { recursive: true, force: true })
}
