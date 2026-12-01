// Strict RFC 4180 CSV: a malformed quote fails the file rather than guessing.
import { fail } from '../problem'

type CsvOptions = { separator?: ',' | ';'; keepEmptyRecords?: boolean; onRow?: (line: number) => void }

export function parseCsv(input: string, file: string, { separator = ',', keepEmptyRecords, onRow }: CsvOptions = {}): string[][] {
  const rows: string[][] = []
  let line = 1, start = 1
  let row: string[] = [], cell = '', quoted = false, closed = false
  let line = 1, rowLine = 1
  function finishRow() {
    const explicitRecord = row.length > 0 || closed
    row.push(cell)
    if (row.some(Boolean) || (keepEmptyRecords && explicitRecord)) {
      rows.push(row)
      onRow?.(rowLine)
    }
  }
  for (let n = input.startsWith('﻿') ? 1 : 0; n < input.length; n++) {
    const ch = input[n]
    if (ch === '\r' || (ch === '\n' && input[n - 1] !== '\r')) line++
    if (ch === '"') {
      if (quoted && input[n + 1] === '"') { cell += '"'; n++ }
      else if (!quoted && (cell !== '' || closed)) fail('CSV', `${file}: unexpected quote inside an unquoted value (line ${rowLine}).`)
      else { closed = quoted; quoted = !quoted }
    } else if (closed && ch !== separator && ch !== '\n' && ch !== '\r') fail('CSV', `${file}: text after a closing quote (line ${rowLine}).`)
    else if (ch === separator && !quoted) { row.push(cell); cell = ''; closed = false }
    else if ((ch === '\n' || ch === '\r') && !quoted) {
      if (ch === '\r' && input[n + 1] === '\n') n++
      finishRow()
      row = []; cell = ''; closed = false
      rowLine = line
    } else cell += ch
  }
  if (quoted) fail('CSV', `${file}: a quoted value is never closed (line ${rowLine}).`)
  finishRow()
  return rows
}

export function parseCsvRows(input: string, file: string, { keepEmptyRecords = false } = {}): { line: number; cells: string[] }[] {
  const lines: number[] = []
  const cells = parseCsv(input, file, { keepEmptyRecords, onRow: line => lines.push(line) })
  return cells.map((cells, index) => ({ line: lines[index], cells }))
}
