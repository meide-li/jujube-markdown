import { EditorView, Decoration, WidgetType } from '@codemirror/view'
import { StateField } from '@codemirror/state'
import { syntaxTree } from '@codemirror/language'
import { parseTable } from './table.js'

// Keep fenced and indented code visually continuous in both editing modes.
// Inline code keeps its separate token highlight.
function codeRows(state) {
  const rows = []
  syntaxTree(state).iterate({
    enter({ name, from, to }) {
      if (name !== 'FencedCode' && name !== 'CodeBlock') return
      const start = state.doc.lineAt(from).number,
        end = state.doc.lineAt(to).number
      for (let i = start; i <= end; i++) {
        const cls = 'code-row' + (i === start ? ' code-start' : '') + (i === end ? ' code-end' : '')
        rows.push(Decoration.line({ class: cls }).range(state.doc.line(i).from))
      }
      return false
    },
  })
  return Decoration.set(rows)
}
export const codeBlocks = StateField.define({
  create: codeRows,
  update(old, tr) {
    return syntaxTree(tr.state) === syntaxTree(tr.startState) && !tr.docChanged ? old : codeRows(tr.state)
  },
  provide: (f) => EditorView.decorations.from(f),
})

export function liveExtension(makeTable, openCell, makePicture) {
  class Picture extends WidgetType {
    constructor(raw) {
      super()
      this.raw = raw
    }
    eq(other) {
      return other.raw === this.raw
    }
    toDOM() {
      return makePicture(this.raw)
    }
  }
  class Grid extends WidgetType {
    constructor(from, raw) {
      super()
      this.from = from
      this.raw = raw
    }
    eq(other) {
      return this.from === other.from && this.raw === other.raw
    }
    toDOM() {
      const box = document.createElement('div')
      box.className = 'live-grid'
      box.contentEditable = 'false'
      const table = makeTable(this.raw)
      box.append(table)
      box.dataset.from = this.from
      for (const cell of table.querySelectorAll('td,th')) {
        cell.tabIndex = 0
        cell.title = '点击编辑单元格 · 增删行列'
        const activate = () =>
          openCell(this.from, this.raw, cell.parentElement.rowIndex, cell.cellIndex, cell)
        cell.onclick = (e) => {
          e.preventDefault()
          activate()
        }
        cell.onkeydown = (e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            activate()
          }
        }
      }
      return box
    }
  }
  const build = (state) => {
    const doc = state.doc,
      sel = state.selection.main
    const ranges = [],
      blocks = []
    const mark = (from, to, cls) => {
      if (to > from) ranges.push(Decoration.mark({ class: cls }).range(from, to))
    }
    const hide = (a, b) => {
      if (b > a) ranges.push(Decoration.replace({}).range(a, b))
    }
    const active = (a, b) => sel.empty && sel.head >= a && sel.head <= b
    const lineStyle = (pos, cls) => ranges.push(Decoration.line({ class: cls }).range(doc.lineAt(pos).from))
    syntaxTree(state).iterate({
      enter(node) {
        const { name, from, to } = node
        if (
          name === 'Image' &&
          from === doc.lineAt(from).from &&
          to === doc.lineAt(from).to &&
          !active(from, to)
        ) {
          const raw = doc.sliceString(from, to)
          if (raw.includes('](')) {
            const range = Decoration.replace({ block: true, widget: new Picture(raw) }).range(from, to)
            blocks.push(range)
            ranges.push(range)
            return false
          }
        }
        if (name === 'Table') {
          const raw = doc.sliceString(from, to)
          if (
            from !== doc.lineAt(from).from ||
            !parseTable(raw) ||
            (sel.empty && sel.head > from && sel.head < to)
          )
            return false
          const range = Decoration.replace({ block: true, widget: new Grid(from, raw) }).range(from, to)
          blocks.push(range)
          ranges.push(range)
          return false
        }
        if (/^ATXHeading/.test(name)) lineStyle(from, 'live-title h' + name.at(-1))
        if (name === 'HeaderMark' && !active(from, to))
          hide(from, to + (doc.sliceString(to, to + 1) === ' ' ? 1 : 0))
        if (name === 'QuoteMark') lineStyle(from, 'live-quote')
        if (name === 'ListMark') {
          mark(from, to, 'live-bullet')
          const line = doc.lineAt(from)
          const prefix = doc.sliceString(line.from, to)
          if (/^\s*(?:\d+[.)]|[+*-])$/.test(prefix)) {
            const spaces = prefix.length - (to - from)
            const indent = spaces * 0.27 + Math.max(0.7, (to - from - 1) * 0.6 + 0.54)
            ranges.push(
              Decoration.line({
                class: 'live-item',
                attributes: { style: '--indent:' + indent + 'em' },
              }).range(line.from),
            )
          }
        }
        if (name === 'FencedCode' || name === 'CodeBlock') return false
        const inline = {
          StrongEmphasis: 'cm-bold',
          Emphasis: 'live-italic',
          Strikethrough: 'live-strike',
          InlineCode: 'cm-code',
        }[name]
        if (inline) {
          const first = node.node.firstChild,
            last = node.node.lastChild
          if (first && last && first.to <= last.from) {
            mark(first.to, last.from, inline)
            if (!active(from, to)) {
              hide(from, first.to)
              hide(last.from, to)
            }
          }
        }
        if (name === 'Link') {
          const marks = node.node.getChildren('LinkMark')
          if (marks.length >= 2 && doc.sliceString(from, from + 1) === '[') {
            mark(marks[0].to, marks[1].from, 'live-link')
            if (!(sel.from < to && sel.to > from) && !active(from, to)) {
              hide(from, marks[0].to)
              hide(marks[1].from, to)
              return false
            }
          }
        }
        if (name === 'Paragraph' || /^ATXHeading/.test(name)) {
          const raw = doc.sliceString(from, to)
          // Lezer may skip emphasis next to CJK punctuation. Never hide code or nested markup.
          for (const m of raw.matchAll(/<u>([^<>\n]+?)<\/u>|\*\*([^*\n]+?)\*\*/g)) {
            const a = from + m.index,
              b = a + m[0].length
            if (syntaxTree(state).resolveInner(a, 1).name !== name || raw[m.index - 1] === '\\') continue
            const left = m[1] ? 3 : 2,
              right = m[1] ? 4 : 2
            mark(a + left, b - right, m[1] ? 'live-under' : 'cm-bold')
            if (!active(a, b)) {
              hide(a, a + left)
              hide(b - right, b)
            }
          }
        }
      },
    })
    return { decorations: Decoration.set(ranges, true), blocks: Decoration.set(blocks, true) }
  }
  const field = StateField.define({
    create: build,
    update(old, tr) {
      return tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState)
        ? build(tr.state)
        : old
    },
    provide: (f) => [
      EditorView.decorations.from(f, (v) => v.decorations),
      EditorView.atomicRanges.of((v) => v.state.field(f).blocks),
    ],
  })
  return [field, EditorView.editorAttributes.of({ class: 'live' })]
}
