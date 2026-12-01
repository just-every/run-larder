import { BarcodeFormat, EncodeHintType, QRCodeWriter } from '@zxing/library'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import type { Row } from './model'

// Escape every data byte so a lot or SKU containing ZPL syntax stays text.
function zplText(value: string) {
  return Array.from(new TextEncoder().encode(value), byte => '_' + byte.toString(16).padStart(2, '0')).join('')
}

export function zebraLot(lot: Row, item: Row, code: string) {
  const fields = [`Lot ${lot.code}`, `SKU ${item.sku}`, ...(lot.dates?.expiresOn ? [`Expires ${lot.dates.expiresOn}`] : [])]
  // 4 × 2 inches at 203 dpi. The text block leaves clear space around the QR symbol.
  return new TextEncoder().encode([
    '^XA', '^CI28', '^PW812', '^LL406',
    ...fields.map((line, i) => `^FO32,${36 + i * 116}^A0N,28,23^FB522,4,1,L,0^FH_^FD${zplText(line)}^FS`),
    `^FO576,100^BQN,2,5^FDQA,${code}^FS`,
    '^XZ',
  ].join('\n') + '\n')
}

export async function jobTraveler(work: Row, item: Row, code: string) {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const hints = new Map<EncodeHintType, string | number>([[EncodeHintType.ERROR_CORRECTION, 'Q'], [EncodeHintType.MARGIN, 0]])
  const qr = new QRCodeWriter().encode(code, BarcodeFormat.QR_CODE, 0, 0, hints)
  const modules = qr.getWidth()
  const margin = 42, width = 612, height = 792
  let page = pdf.addPage([width, height]), y = height - margin

  // The standard PDF font can print Western characters. Direct operators to
  // the original pinned text if a label cannot be represented on paper.
  const printable = (value: string) => {
    try { font.encodeText(value); return value }
    catch { return '[See Larder for this text]' }
  }
  function draw(value: string, x: number, at: number, size: number) {
    page.drawText(value, { x, y: at, size, font })
  }
  function line(value: string, size = 11, maxWidth = width - 2 * margin) {
    // Wrap even unbroken text such as an imported operation name.
    let part = ''
    for (const word of printable(value.replace(/\s+/g, ' ')).split(' ')) {
      const next = part ? `${part} ${word}` : word
      if (font.widthOfTextAtSize(next, size) <= maxWidth) { part = next; continue }
      if (part) write(part)
      part = ''
      for (const char of word) {
        if (font.widthOfTextAtSize(part + char, size) > maxWidth) { write(part); part = '' }
        part += char
      }
    }
    if (part) write(part)

    function write(text: string) {
      if (y < margin) {
        page = pdf.addPage([width, height])
        draw(`Job traveler ${work.reference} / BOM revision ${work.bomRevision}`, margin, height - margin, 11)
        y = height - margin - 28
      }
      draw(text, margin, y, size)
      y -= size + 5
    }
  }

  line(`Job traveler ${work.reference}`, 20, 386)
  line(`${item.sku} / ${item.name}`, 12, 386)
  line(`Quantity ${work.quantity} ${item.baseUnit}  |  Due ${work.requiredBy}`, 11, 386)
  line(`Pinned BOM revision ${work.bomRevision}  |  Job version ${work.version}  |  ${work.status}`, 11, 386)
  const dot = 3, left = width - margin - modules * dot, bottom = height - 144
  for (let row = 0; row < modules; row++) {
    for (let col = 0; col < modules; col++) {
      if (qr.get(col, row)) page.drawRectangle({ x: left + col * dot, y: bottom + (modules - row - 1) * dot, width: dot, height: dot })
    }
  }
  y = Math.min(y - 12, bottom - 28)
  line('Pinned operations', 15)
  line(work.routing?.length ? 'Open the work order in Larder for pinned instructions and drawings.' : 'No operations are specified on this revision.')
  for (const [index, step] of (work.routing ?? []).entries()) {
    y -= 12
    line(`Step ${step.sequence ?? index + 1}`, 13)
    line(step.name, 12)
    const centers = step.eligibleCentres?.length ? step.eligibleCentres : step.workCentre ? [step.workCentre] : []
    if (centers.length) line(`Work centers: ${centers.join(', ')}`)
    line('Completed by __________________    Date __________    Quantity __________')
  }
  return pdf.save()
}
