import { LRLanguage, StreamLanguage, languageDataProp } from '@codemirror/language'
import { highlightTree, styleTags, tagHighlighter, tags as t } from '@lezer/highlight'
import { parser as javascript } from '@lezer/javascript'
import { parser as css } from '@lezer/css'
import { parser as html } from '@lezer/html'

// Both renderers use the same language definitions. Restrict the palette to code,
// leaving Markdown emphasis, inline code and the surrounding document untouched.
const languages = new Map()
function register(names, language) {
  for (const name of names.split(' ')) languages.set(name, language)
}
export function codeLanguage(name) {
  return languages.get(name?.toLowerCase()) ?? null
}
const js = javascript.configure({
  props: [
    styleTags({
      'ParamList/VariableDefinition': t.local(t.variableName),
      'TemplateString/Interpolation!': t.string,
    }),
  ],
})
for (const [aliases, dialect] of [
  ['js javascript mjs cjs node json jsonc', ''],
  ['ts typescript mts cts', 'ts'],
  ['jsx', 'jsx'],
  ['tsx', 'ts jsx'],
]) {
  register(aliases, LRLanguage.define({ parser: js.configure({ dialect }) }))
}
register('html xml svg', LRLanguage.define({ parser: html }))
register('css', LRLanguage.define({ parser: css }))

// Small lexical modes for snippets whose full grammars aren't bundled with the editor.
function snippet(names, keywords, comment) {
  const words = new Set(keywords.split(' '))
  const sql = comment === '--'
  return StreamLanguage.define({
    name: names.split(' ')[0],
    startState: () => ({ end: '', kind: '' }),
    token(stream, state) {
      if (!state.end) {
        if (stream.eatSpace()) return null
        if (stream.match(comment)) {
          stream.skipToEnd()
          return 'comment'
        }
        if (comment !== '#' && stream.match('/*')) {
          state.end = '*/'
          state.kind = 'comment'
        } else if (names.startsWith('py') && (stream.match('"""') || stream.match("'''"))) {
          state.end = stream.current()
          state.kind = 'string'
        } else if (stream.match(/^(?:"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?)/)) {
          return 'string'
        } else if (stream.match(/^(?:0[xX][\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/)) {
          return 'number'
        } else if (stream.match(/^[A-Za-z_]\w*/)) {
          const word = stream.current()
          if (words.has(sql ? word.toLowerCase() : word)) return 'keyword'
          if (
            /^(?:int|float|double|long|char|str|string|bool|boolean|void|auto|size_t|String|unsigned)$/.test(
              word,
            )
          )
            return 'typeName'
          if (stream.match(/^\s*\(/, false)) return 'variableName.function'
          if (/^(?:true|false|null|nil|none)$/i.test(word)) return 'atom'
          return null
        } else {
          const c = stream.next()
          return /[=+*/<>!%-]/.test(c) ? 'operator' : null
        }
      }
      const end = stream.string.indexOf(state.end, stream.pos)
      if (end < 0) stream.skipToEnd()
      else {
        stream.pos = end + state.end.length
        state.end = ''
      }
      return state.kind
    },
  })
}
for (const args of [
  [
    'py python python3',
    'def class return import as from if elif else for in while try with except finally raise pass break continue async await yield and or not is lambda global assert',
    '#',
  ],
  [
    'c cc cpp c++ h hpp java go golang',
    'if else for switch case default while do break continue return try catch throw import package public private protected static final class interface new extends implements this const constexpr using namespace struct enum template typename include define virtual override inline sizeof auto func range defer var type map chan go select',
    '//',
  ],
  [
    'sh bash zsh shell',
    'if then else elif fi in case esac for while do done function export local echo return exit set',
    '#',
  ],
  [
    'sql mysql postgresql',
    'select from where left right inner outer full join on group order by as having limit offset distinct union all and or not in case when then else end insert into values update set delete create table drop alter with asc desc is like between over partition',
    '--',
  ],
])
  register(args[0], snippet(...args))

const scopes = new Set([...languages.values()].map((lang) => lang.data))
const palette = [
  { tag: t.comment, class: 'syn-comment' },
  { tag: [t.keyword, t.modifier, t.self], class: 'syn-keyword' },
  {
    tag: [
      t.typeName,
      t.className,
      t.tagName,
      t.definition(t.variableName),
      t.function(t.variableName),
      t.function(t.propertyName),
    ],
    class: 'syn-name',
  },
  { tag: [t.local(t.variableName), t.attributeName, t.propertyName], class: 'syn-param' },
  { tag: [t.string, t.attributeValue, t.regexp], class: 'syn-string' },
  { tag: [t.number, t.bool, t.atom, t.null, t.color], class: 'syn-value' },
  { tag: t.operator, class: 'syn-op' },
]
export const codeColors = tagHighlighter(palette, {
  scope: (node) => scopes.has(node.prop(languageDataProp)),
})

// Paint ranges over the original text node. Search, copy and notes can still span multiple tokens.
export function colorPreview(article) {
  const layers = new Map()
  for (const item of palette) CSS.highlights.delete(item.class)
  for (const code of article.querySelectorAll('pre[data-language] > code')) {
    const lang = codeLanguage(code.parentElement.dataset.language)
    const node = code.firstChild
    if (!lang || node?.nodeType !== Node.TEXT_NODE || node.length > 100000) continue
    highlightTree(lang.parser.parse(node.data), codeColors, (from, to, cls) => {
      if (!layers.has(cls)) {
        const layer = new Highlight()
        layer.priority = -2
        layers.set(cls, layer)
      }
      layers
        .get(cls)
        .add(new StaticRange({ startContainer: node, startOffset: from, endContainer: node, endOffset: to }))
    })
  }
  for (const [name, layer] of layers) CSS.highlights.set(name, layer)
}
