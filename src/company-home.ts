import { fontHead } from './base/font-head'
import { rejectedResponse } from './base/rejected-response'
import { themeFrame } from './base/theme-frame'
import { installationBrand, installationTheme } from './installation-brand'
import type { CompanyProfile } from './company-profile.server'

const escape = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
const dayNames = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' }

export async function companyHome(request: Request, company: CompanyProfile, signedIn: boolean): Promise<Response> {
  const headers = {
    'cache-control': 'no-store, no-transform', 'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff', 'x-rer-document': 'company-home',
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return rejectedResponse(request, new Response(null, { status: 405, headers: { ...headers, allow: 'GET, HEAD' } }))
  }
  const frame = await themeFrame({ href: installationTheme, accentColor: installationBrand.primaryColor })
  const name = escape(company.name)
  const offers = company.offers.map(offer => '<li><strong>' + escape(offer.name) + '</strong>'
    + (offer.description ? '<br>' + escape(offer.description) : '') + '</li>').join('')
  const emailAddress = encodeURIComponent(company.email).replace('%40', '@')
  const phoneParts = /^(\+?[\d(). -]+?)(?:\s*(?:ext\.?|x|#)\s*(\d+))?$/i.exec(company.phone)
  const phone = phoneParts?.[1].replace(/[(). -]/g, '') ?? ''
  const extension = phoneParts?.[2] ? `;ext=${phoneParts[2]}` : ''
  const contact = [
    company.email && `<li><a href="mailto:${emailAddress}?subject=Quote%20enquiry">Email for a quote</a> · ${escape(company.email)}</li>`,
    company.phone && (/^\+?\d{7,15}$/.test(phone)
      ? `<li><a href="tel:${phone}${extension}">${escape(company.phone)}</a></li>` : `<li>${escape(company.phone)}</li>`),
    company.website && `<li><a href="${escape(company.website)}">Visit our website</a></li>`,
  ].filter(Boolean).join('')
  const hours = company.hours.map(({ day, ranges }) =>
    `<dt>${dayNames[day]}</dt><dd>${ranges.length ? ranges.map(escape).join(', ') : 'Closed'}</dd>`).join('')
  const html = `<!doctype html><html lang="en"${frame.htmlClass}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name}</title>${fontHead}${frame.head}</head><body><main>
    <h1>${name}</h1>${company.about ? '<p>' + escape(company.about) + '</p>' : ''}
    ${offers ? '<h2>What we make and offer</h2><ul>' + offers + '</ul>' : ''}
    ${contact ? '<h2>Quote enquiries</h2><p>Tell us what you need, how many and when.</p><ul>' + contact + '</ul>' : ''}
    ${hours ? '<h2>Contact hours</h2>' + (company.timeZone ? '<p>' + escape(company.timeZone) + '</p>' : '') + '<dl>' + hours + '</dl>' : ''}
    <footer><a href="${signedIn ? '/app' : '/signin?returnTo=%2Fapp'}">${signedIn ? 'Open workspace' : 'Staff sign in'}</a></footer>
    </main></body></html>`
  return new Response(request.method === 'HEAD' ? null : html, { headers: { ...headers,
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': `default-src 'none'; base-uri 'none'; frame-ancestors 'none'; ${frame.policy}`,
  } })
}
