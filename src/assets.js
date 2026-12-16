// Only the desktop-provided path selects the document directory. The webview never sends a root.
import { getResourcePath } from '@openai/mcp-extensions'
import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join } from 'node:path'
import { z } from 'zod'

const limit = 8 * 1024 * 1024
const formats = new Map(
  Object.entries({
    png: 'png',
    jpg: 'jpeg',
    jpeg: 'jpeg',
    gif: 'gif',
    webp: 'webp',
    svg: 'svg+xml',
    avif: 'avif',
  }),
)
const fail = () => {
  throw Error('无法访问此图片')
}
function validate(data, ext) {
  if (!data.length || data.length > limit) fail()
  const magic = data.subarray(0, 16).toString('latin1')
  const type = formats.get(ext)
  if (
    !type ||
    !{
      png: magic.startsWith('\x89PNG\r\n\x1a\n'),
      jpeg: magic.startsWith('\xff\xd8\xff'),
      webp: magic.startsWith('RIFF') && magic.slice(8, 12) === 'WEBP',
      gif: /^GIF8[79]a/.test(magic),
      avif: /^....ftypavi[fs]/s.test(magic),
      'svg+xml': /<svg[\s>]/i.test(data.subarray(0, 4096).toString()),
    }[type]
  )
    fail()
  return 'image/' + type
}
async function folder(meta) {
  const path = getResourcePath(meta)
  if (!path || !isAbsolute(path) || !/\.(md|markdown)$/i.test(path) || !(await lstat(path)).isFile()) fail()
  return realpath(dirname(path))
}
async function child(dir, name, create = false) {
  const path = join(dir, name)
  if (create)
    await mkdir(path).catch((e) => {
      if (e.code !== 'EEXIST') throw e
    })
  if (!(await lstat(path)).isDirectory()) fail()
  return path
}
async function read(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > limit) fail()
    const data = Buffer.alloc(stat.size)
    const { bytesRead } = await handle.read(data)
    if (bytesRead !== stat.size) fail()
    return data
  } finally {
    await handle.close()
  }
}
const error = { isError: true, content: [{ type: 'text', text: '图片不可用' }] }
export function registerAssets(server) {
  server.registerTool(
    'read_markdown_image',
    {
      description: 'Read one local image relative to the open Markdown file.',
      inputSchema: { path: z.string().max(1024) },
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { visibility: ['app'] } },
    },
    async ({ path }, { _meta }) => {
      try {
        let dir = await folder(_meta)
        const parts = path.split('/').filter((p) => p !== '.')
        if (!parts.length || parts.some((p) => !p || p.startsWith('.') || /[\\:\x00-\x1f]/.test(p))) fail()
        const name = parts.pop()
        const ext = extname(name).slice(1).toLowerCase()
        if (!formats.has(ext)) fail()
        for (const part of parts) dir = await child(dir, part)
        const data = await read(join(dir, name))
        const mimeType = validate(data, ext)
        return { content: [{ type: 'image', mimeType, data: data.toString('base64') }] }
      } catch {
        return error
      }
    },
  )
  server.registerTool(
    'save_markdown_image',
    {
      description: 'Save a pasted image under assets next to the open Markdown file without replacing files.',
      inputSchema: {
        name: z.string().regex(/^jujube-[a-f0-9]{32}\.(png|jpg|webp|gif|avif)$/),
        data: z.string().max(Math.ceil(limit / 3) * 4),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      _meta: { ui: { visibility: ['app'] } },
    },
    async ({ name, data }, { _meta }) => {
      try {
        const bytes = Buffer.from(data, 'base64')
        validate(bytes, extname(name).slice(1))
        const path = join(await child(await folder(_meta), 'assets', true), name)
        try {
          const handle = await open(path, 'wx', 0o600)
          try {
            await handle.writeFile(bytes)
          } finally {
            await handle.close()
          }
        } catch (e) {
          // A retry after a Markdown save conflict may already have written this exact image.
          if (e.code !== 'EEXIST' || !(await read(path)).equals(bytes)) fail()
        }
        return { content: [{ type: 'text', text: 'assets/' + name }] }
      } catch {
        return error
      }
    },
  )
}
