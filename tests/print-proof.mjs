import assert from 'node:assert/strict'
import { BinaryBitmap, DecodeHintType, HybridBinarizer, QRCodeReader, RGBLuminanceSource } from '@zxing/library'
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import QRCode from 'qrcode'

// Render the QR field using the downloaded ZPL's data, page size, origin,
// magnification and correction level. Decode the resulting station pixels.
export function readZebra(zpl) {
  const size = /\^PW(\d+)\s+\^LL(\d+)/.exec(zpl)
  const qr = /\^FO(\d+),(\d+)\^BQN,2,(\d+)\^FD([LMQH])A,([^\r\n^]+)\^FS/.exec(zpl)
  assert.ok(size && qr, 'ZPL includes the label dimensions and a Model 2 QR field')
  const [, width, height] = size.map(Number)
  const [, left, top, scale] = qr.map(Number)
  // Byte mode covers printers that do not split the payload into segments.
  const { modules } = QRCode.create([{ data: qr[5], mode: 'byte' }], { errorCorrectionLevel: qr[4] })
  const pixels = new Uint8ClampedArray(width * height).fill(255)
  const quiet = scale * 4
  assert.ok(left >= quiet && top >= quiet && left + modules.size * scale + quiet <= width && top + modules.size * scale + quiet <= height)
  for (let y = 0; y < modules.size * scale; y++) {
    for (let x = 0; x < modules.size * scale; x++) {
      if (modules.get(Math.floor(y / scale), Math.floor(x / scale))) pixels[(top + y) * width + left + x] = 0
    }
  }
  const image = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(pixels, width, height)))
  return new QRCodeReader().decode(image, new Map([[DecodeHintType.PURE_BARCODE, true]])).getText()
}

export async function readTraveler(bytes) {
  const pdf = await PDFDocument.load(bytes)
  return pdf.getPages().flatMap(page => {
    const contents = page.node.Contents()
    const streams = contents instanceof PDFArray ? contents.asArray().map(ref => pdf.context.lookup(ref, PDFRawStream)) : [contents]
    return streams.flatMap(stream => {
      const content = new TextDecoder().decode(decodePDFRawStream(stream).decode())
      return [...content.matchAll(/<([\da-f]+)> Tj/gi)].map(match => Buffer.from(match[1], 'hex').toString('latin1'))
    })
  }).join('\n')
}
