// Only top-level Markdown fences count. Retain source offsets (including BOM
// and CRLF) and zero-based line indices for navigation and edits.
export function* markdownFences(source) {
  let start = 0, line = 0, open = null
  let metadata = /^\uFEFF?---[ \t]*\r?\n/.test(source)
  while (start < source.length) {
    const lf = source.indexOf('\n', start)
    const end = lf < 0 ? source.length : lf + 1
    let raw = source.slice(start, lf < 0 ? end : lf).replace(/\r$/, '')
    if (!line) raw = raw.replace(/^\uFEFF/, '')
    if (metadata) {
      if (line && /^(?:---|\.\.\.)[ \t]*$/.test(raw)) metadata = false
    } else if (open) {
      const close = /^ {0,3}(```+|~~~+)[ \t]*$/.exec(raw)
      if (close && close[1][0] === open.marker[0] && close[1].length >= open.marker.length) {
        yield {...open, end, to:line, contentEnd:start, closed:true}
        open = null
      }
    } else {
      const match = /^ {0,3}(```+|~~~+)/.exec(raw)
      if (match) {
        const hint = raw.slice(match[0].length).trim()
        if (match[1][0] !== '`' || !hint.includes('`')) {
          const lang = hint.split(/[ \t]/, 1)[0].toLowerCase()
          open = {lang, marker:match[1], start, offset:end, from:line+1}
        }
      }
    }
    start = end
    line++
  }
  if (open) yield {...open, end:start, to:line, contentEnd:start, closed:false}
}
