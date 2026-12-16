import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
const out = 'plugins/jujube-md/'
const bundle = async (entry, platform) =>
  build({
    entryPoints: ['src/' + entry + '.js'],
    platform,
    bundle: true,
    metafile: true,
    minify: true,
    format: platform === 'node' ? 'cjs' : 'iife',
    write: false,
    target: platform === 'node' ? 'node22' : 'chrome130',
    legalComments: 'inline',
  })
const mermaid = 'node_modules/mermaid/'
const library = gzipSync(readFileSync(mermaid + 'dist/mermaid.min.js'), { level: 9 }).toString('base64')
writeFileSync(
  out + 'Mermaid-NOTICES.txt',
  ['LICENSE', 'THIRD_PARTY_NOTICES'].map((file) => readFileSync(mermaid + file, 'utf8')).join('\n'),
)
const server = await bundle('server', 'node')
const app = await bundle('view', 'browser')
const read = (name) => readFileSync('src/' + name, 'utf8')
writeFileSync(out + 'server.cjs', server.outputFiles[0].contents)
writeFileSync(
  out + 'editor.html',
  read('view.html')
    .replace('/*mermaid*/', library)
    .replace('/*css*/', () => read('style.css'))
    .replace('/*app*/', () => app.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')),
)

// Include licenses for the packages esbuild actually incorporated in the two bundles.
const packages = new Set()
for (const bundle of [app, server]) {
  for (const output of Object.values(bundle.metafile.outputs)) {
    for (const input of Object.keys(output.inputs)) {
      const match = input.match(/^(.+\/)?node_modules\/(?:@[^/]+\/)?[^/]+/)
      if (match) packages.add(match[0])
    }
  }
}
const notices = []
for (const dir of [...packages].sort()) {
  const { name, version, license } = JSON.parse(readFileSync(dir + '/package.json', 'utf8'))
  const files = readdirSync(dir).filter((file) => /^(license|copying|notice)/i.test(file)).sort()
  if (!files.length) throw Error('Missing license for ' + name)
  notices.push([name + ' ' + version + ' (' + license + ')',
    ...files.map((file) => readFileSync(dir + '/' + file, 'utf8').trim().replace(/[ \t]+$/gm, ''))].join('\n\n'))
}
writeFileSync(out + 'THIRD_PARTY_NOTICES.txt', notices.join('\n\n' + '-'.repeat(72) + '\n\n') + '\n')
