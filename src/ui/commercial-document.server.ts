import { installationBrand } from '../installation-brand'
import { isDocumentColor } from '../larder/business'
import { decimal, format, sum, times } from '../larder/decimal'
import type { DocumentKind } from '../larder/document-kind'
import type { Row, State } from '../larder/model'
import { quoteDocumentTerms } from '../larder/sales-money'
import { day, qty, unitLabel } from './format'

const escape = (value: string) => value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`)
const printScript = "document.querySelector('#print').addEventListener('click', () => window.print())"
const cspHash = async (value: string) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))))
const style = `
  * { box-sizing: border-box }
  body { margin: 0; background: #f4f4f2; color: #202320; font: 1rem/1.45 system-ui, sans-serif }
  main, nav { max-width: 52rem; margin: auto }
  nav { display: flex; justify-content: space-between; align-items: center; gap: 1rem; padding: .75rem 1rem }
  a { color: inherit }
  button { min-height: 44px; padding: .5rem 1rem; border: 1px solid currentColor; border-radius: .35rem; background: white; color: inherit; font: inherit; cursor: pointer }
  main { background: white; border-top: .35rem solid var(--accent); padding: clamp(1rem, 4vw, 2.75rem); overflow-wrap: anywhere }
  h1 { margin: 0 0 .5rem; font-size: clamp(1.4rem, 4vw, 2rem) }
  header { margin-bottom: 1.5rem }
  header p, dl { margin: 0 }
  address, .address { font-style: normal; white-space: pre-line }
  .company { font-weight: 700; font-size: 1.2rem }
  .facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr)); gap: .75rem 1rem; margin: 1.25rem 0 }
  dt, small { display: block; color: #4d554d }
  dd { margin: 0 }
  table { width: 100%; border-collapse: collapse; table-layout: fixed }
  th, td { padding: .55rem .3rem; border-bottom: 1px solid #d2d8d2; text-align: left; vertical-align: top }
  th:first-child { width: 40% }
  .num { text-align: right; font-variant-numeric: tabular-nums }
  tfoot { font-weight: 700 }
  @page { margin: 15mm }
  @media print {
    body { background: white; font-size: 10pt }
    main { max-width: none; padding: .5rem 0 0 }
    nav, .setup-hint { display: none }
    header, tr { break-inside: avoid }
    thead { display: table-header-group }
    tfoot { display: table-row-group }
  }
`

type Address = { street: string; city: string; state: string; postalCode: string; country: string }
const addressText = (address: Address) => `${address.street}\n${address.city}, ${address.state} ${address.postalCode}\n${address.country}`
const exactMoney = (value: string) => {
  const [whole, fraction = ''] = value.split('.')
  return `${qty(whole)}.${fraction.padEnd(2, '0')}`
}

export async function commercialDocument(s: State, kind: DocumentKind, record: Row, displayName: string, owner: boolean) {
  const quote = kind === 'quote'
  const title = `${quote ? 'Quote' : 'Purchase order'} ${record.reference}`
  const id = encodeURIComponent(record.id)
  const back = quote ? `/app#orders/${id}` : `/app#make/po/${id}`
  const profile = s.businessProfiles[0], company = displayName || profile?.legalName
  const color = isDocumentColor(profile?.documentColor) ? profile.documentColor : installationBrand.primaryColor
  const css = `:root{--accent:${color}}${style}`
  const party = s.parties.find(p => p.id === (quote ? record.customerId : record.supplierId))
  const recipient = quote ? party?.name : record.supplierSnapshot?.name ?? party?.name
  const quoteTerms = quote ? quoteDocumentTerms(record) : undefined
  const currency = quoteTerms?.currency ?? record.currency ?? 'USD'
  type Line = { itemId: string; quantity: string; unitPrice: string; expectedDate?: string; configuration?: { explanation?: string } }
  const lines = (record.lines as Line[]).map((line, index) => {
    const item = s.items.find(i => i.id === line.itemId), quantity = decimal(line.quantity)
    const quoted = quoteTerms?.lines[index]
    const amount = quoted?.amount ?? times(quantity, decimal(line.unitPrice))
    return { ...line, item, amount, unitPrice: quoted?.unitPrice ?? line.unitPrice, discount: quoted?.discount ?? null }
  })
  const total = quoteTerms?.total ?? record.exposure ?? format(sum(lines.map(line => line.amount)))
  const fact = (label: string, value: string) => `<div><dt>${label}</dt><dd class="address">${escape(value)}</dd></div>`
  const partnerRef = quote ? record.customerReference : record.supplierReference
  const details = [
    fact(quote ? 'Customer' : 'Supplier', recipient ?? '—'),
    fact(quoteTerms?.reviewed ? 'Requested delivery' : quote ? 'Promised date' : 'Expected delivery', day(quote ? record.promiseDate : record.expectedDate)),
    ...(quoteTerms?.validUntil ? [fact('Valid through', day(quoteTerms.validUntil))] : []),
    ...(quoteTerms?.paymentTerms ? [fact('Payment terms', quoteTerms.paymentTerms)] : []),
    ...(partnerRef ? [fact(quote ? 'Customer reference' : 'Supplier reference', partnerRef)] : []),
    ...(quote && record.billingAddress ? [fact('Bill to', record.billingAddress)] : []),
    ...(quote && record.shippingAddress ? [fact('Ship to', record.shippingAddress)] : []),
    ...(!quote && profile?.shippingAddress ? [fact('Ship to', addressText(profile.shippingAddress))] : []),
  ].join('')
  const body = lines.map(line => `<tr>
    <th scope="row">${escape(line.item?.name ?? 'Item')}${line.item?.sku ? ` <small>${escape(line.item.sku)}</small>` : ''}
    ${quote && line.configuration?.explanation ? `<small>${escape(line.configuration.explanation)}</small>` : ''}
    ${!quote ? `<small>Due ${escape(day(line.expectedDate ?? record.expectedDate))}</small>` : ''}</th>
    <td class="num">${escape(qty(line.quantity))} <small>${escape(unitLabel(line.item?.baseUnit))}</small></td>
    <td class="num">${escape(exactMoney(line.unitPrice))}</td>
    ${line.discount !== null ? `<td class="num">${escape(exactMoney(line.discount))}</td>` : ''}
    <td class="num">${escape(exactMoney(format(line.amount)))}</td>
  </tr>`).join('')
  const subtotalColumns = quoteTerms?.reviewed ? 4 : 3
  const freight = quoteTerms?.freight === undefined ? '' : `<tr><th scope="row" colspan="${subtotalColumns}">Freight</th><td class="num">${escape(exactMoney(quoteTerms.freight))}</td></tr>`
  const [styleHash, scriptHash] = await Promise.all([cspHash(css), cspHash(printScript)])

  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title><style>${css}</style>
    </head><body><nav aria-label="Document actions"><a href="${back}">Return to ${quote ? 'quote' : 'purchase order'}</a><button id="print" type="button">Print</button></nav>
    <main><header><h1>${escape(title)}</h1>
    ${company ? `<p class="company">${escape(company)}</p>` : ''}
    ${profile?.legalName && profile.legalName !== company ? `<p>${escape(profile.legalName)}</p>` : ''}
    ${profile?.billingAddress ? `<address>${escape(addressText(profile.billingAddress))}</address>` : `<p class="setup-hint">Company name and address can be set in ${owner ? '<a href="/app#settings">US business settings</a>' : 'US business settings'}.</p>`}
    </header><dl class="facts">${details}</dl>
    <table aria-label="Document line items"><thead><tr><th scope="col">Item</th><th scope="col" class="num">Quantity</th><th scope="col" class="num">Unit price</th>${quoteTerms?.reviewed ? '<th scope="col" class="num">Discount</th>' : ''}<th scope="col" class="num">Amount</th></tr></thead>
    <tbody>${body}</tbody><tfoot>${freight}<tr><th scope="row" colspan="${subtotalColumns}">Total (${escape(currency)})</th><td class="num">${escape(exactMoney(total))}</td></tr></tfoot></table>
    ${quote && installationBrand.quoteFooter ? `<footer>${escape(installationBrand.quoteFooter)}</footer>` : ''}
    </main><script>${printScript}</script></body></html>`, { headers: {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store, no-transform',
    'content-security-policy': `default-src 'none'; style-src 'sha256-${styleHash}'; script-src 'sha256-${scriptHash}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  } })
}
