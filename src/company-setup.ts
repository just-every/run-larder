import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'

const weekdays = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const

export type CompanyProfile = {
  name: string
  publicPage: boolean
  about: string
  offers: { name: string; description: string }[]
  hours: { day: typeof weekdays[number]; ranges: string[] }[]
  timeZone: string
  email: string
  phone: string
  website: string
}

const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : ''
const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

function publicWebsite(value: unknown) {
  if (typeof value !== 'string' || !URL.canParse(value)) return ''
  const url = new URL(value)
  return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''
}

export function projectCompanySetup(content: FirstRunContent | undefined, brandName: string) {
  if (!content) return { withdrawQuotePage: false }
  const publicPage = content.publishQuotePage === true
  const email = publicPage ? text(content.email, 254) : ''
  const suppliedHours = object(publicPage ? content.hours : undefined)
  const profile: CompanyProfile = {
    name: text(content.name, 120) || brandName,
    publicPage,
    about: text(content.about, 500),
    offers: (Array.isArray(content.offers) ? content.offers.slice(0, 50) : [])
      .map(offer => ({ name: text(object(offer).name, 160), description: text(object(offer).description, 500) }))
      .filter(offer => offer.name),
    hours: weekdays.flatMap(day => {
      const ranges = suppliedHours[day]
      return Array.isArray(ranges) ? [{ day, ranges: ranges.filter((range): range is string =>
        typeof range === 'string' && /^\d{2}:\d{2}-\d{2}:\d{2}$/.test(range)) }] : []
    }),
    timeZone: '',
    email: /^[^\s@]+@[^\s@]+$/.test(email) ? email : '',
    phone: publicPage ? text(content.phone, 40) : '',
    website: publicPage ? publicWebsite(content.website) : '',
  }
  if (profile.hours.length) profile.timeZone = text(content.timeZone, 80)
  const hasContent = profile.about || profile.offers.length || profile.hours.length
    || profile.email || profile.phone || profile.website
  return { profile: hasContent ? profile : undefined, withdrawQuotePage: content.publishQuotePage === false }
}
