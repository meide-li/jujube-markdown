import { registerAssets } from './assets.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
const server = new McpServer({ name: 'jujube-md', version: '2.3.2' })
const uri = 'ui://jujube-md/editor.html'
const mimeType = 'text/html;profile=mcp-app'
const html = readFileSync(join(__dirname, 'editor.html'), 'utf8')
server.registerResource('Jujube Markdown', uri, { mimeType }, async () => ({
  contents: [
    {
      uri,
      mimeType,
      text: html,
      _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: false } },
    },
  ],
}))
server.registerTool(
  'open_markdown',
  {
    title: 'Jujube Markdown',
    description: 'Open the selected Markdown document in Jujube Markdown.',
    inputSchema: { file: z.object({ name: z.string().min(1), resourceUri: z.string().min(1) }) },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: {
      ui: { resourceUri: uri, visibility: ['app'] },
      'openai/ui': { entrypoints: [{ type: 'file', extensions: ['.md', '.markdown'] }] },
    },
  },
  async () => ({ content: [] }),
)
registerAssets(server)
server.connect(new StdioServerTransport()).catch(() => process.exit(1))
