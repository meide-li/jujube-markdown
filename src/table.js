// Preserve existing separators, padding and alignment. Reject ambiguous/ragged tables.
function parseRow(line) {
  const cells = []
  let start = 0
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') {
      i++
      continue
    }
    if (line[i] === '|') {
      cells.push(line.slice(start, i))
      start = i + 1
    }
  }
  cells.push(line.slice(start))
  let left = '',
    right = ''
  if (cells.length > 1 && !cells[0].trim()) left = cells.shift() + '|'
  if (cells.length > 1 && !cells.at(-1).trim()) right = '|' + cells.pop()
  return { cells, left, right }
}
export function parseTable(raw) {
  const rows = raw.split('\n').map(parseRow)
  const n = rows[0].cells.length
  if (
    !n ||
    rows.length < 2 ||
    rows.some((r) => r.cells.length !== n) ||
    rows[1].cells.some((s) => !/^:?-+:?$/.test(s.trim()))
  )
    return null
  return rows
}
function escapePipes(value) {
  let out = ''
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '\\' && i + 1 < value.length) out += value[i] + value[++i]
    else out += value[i] === '|' ? '\\|' : value[i]
  }
  return /(^|[^\\])(\\\\)*\\$/.test(out) ? out + '\\' : out
}
export function editTable(raw, row, col, value, action) {
  const rows = parseTable(raw)
  const cells = rows[row].cells
  const original = cells[col]
  if (value !== original.trim()) {
    const padding = original.match(/^\s*/)[0]
    cells[col] = padding + escapePipes(value.trim()) + (original.trim() ? original.match(/\s*$/)[0] : ' ')
  }
  if (action === 'addRow')
    rows.splice(Math.max(1, row) + 1, 0, { left: '|', right: '|', cells: cells.map(() => '  ') })
  if (action === 'delRow' && row > 1) rows.splice(row, 1)
  if (action === 'addCol')
    rows.forEach((r, i) => r.cells.splice(col + 1, 0, i === 1 ? ' --- ' : i === 0 ? ' 新列 ' : '  '))
  if (action === 'delCol' && cells.length > 1) rows.forEach((r) => r.cells.splice(col, 1))
  const result = rows
    .map((r) => {
      const frame = r.cells.length === 1 || !r.cells[0].trim() || !r.cells.at(-1).trim()
      return (r.left || (frame ? '|' : '')) + r.cells.join('|') + (r.right || (frame ? '|' : ''))
    })
    .join('\n')
  return parseTable(result) ? result : null
}
