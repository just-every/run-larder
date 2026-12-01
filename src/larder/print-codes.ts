export type PrintKind = 'lot' | 'traveler'

export const printCode = (kind: PrintKind, id: string) =>
  `LARDER-${kind === 'lot' ? 'LOT' : 'JOB'}:${id}`

export function printedCode(code: string): { kind: PrintKind; id: string } | undefined {
  // Some hardware scanners prepend the AIM QR symbology identifier.
  const match = /^(?:\]Q[1-6])?LARDER-(LOT|JOB):([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.exec(code.trim())
  if (match) return { kind: match[1].toUpperCase() === 'LOT' ? 'lot' : 'traveler', id: match[2].toLowerCase() }
}
