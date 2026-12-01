// Strict RFC 4180 CSV: a malformed quote fails the file rather than guessing.
import { fail } from '../problem'

export function parseCsv(input: string, file: string, rowLines?: number[]): string[][] {
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false, closed = false
  let line = 1, start = 1
  const saveRow = () => {
    row.push(cell)
    if (row.some(Boolean)) { rows.push(row); rowLines?.push(start) }
  }
  for (let n = input.startsWith('﻿') ? 1 : 0; n < input.length; n++) {
    const ch = input[n]
    if (ch === '"') {
      if (quoted && input[n + 1] === '"') { cell += '"'; n++ }
      else if (!quoted && (cell !== '' || closed)) fail('CSV', `${file}: unexpected quote inside an unquoted value (line ${line}).`)
      else { closed = quoted; quoted = !quoted }
    } else if (closed && ch !== ',' && ch !== '\n' && ch !== '\r') fail('CSV', `${file}: text after a closing quote (line ${rows.length + 1}).`)
    else if (ch === ',' && !quoted) { row.push(cell); cell = ''; closed = false }
    else if ((ch === '\n' || ch === '\r') && !quoted) {
      if (ch === '\r' && input[n + 1] === '\n') n++
      saveRow()
      start = line + 1
      row = []; cell = ''; closed = false
    } else cell += ch
    if (ch === '\n' || (ch === '\r' && (!quoted || input[n + 1] !== '\n'))) line++
  }
  if (quoted) fail('CSV', `${file}: a quoted value is never closed.`)
  saveRow()
  return rows
}
