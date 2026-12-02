import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'
import type { Bindings } from './auth.server'
import branding from './branding.json'

const weekdays = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const

export interface CompanyProfile {
  name: string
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

export async function applyCompanyProfile({ DB }: Bindings, content: FirstRunContent) {
  const email = text(content.email, 254)
  const suppliedHours = object(content.hours)
  const profile: CompanyProfile = {
    name: text(content.name, 120) || branding.name,
    about: text(content.about, 500),
    offers: (Array.isArray(content.offers) ? content.offers.slice(0, 50) : [])
      .map(offer => ({ name: text(object(offer).name, 160), description: text(object(offer).description, 500) }))
      .filter(offer => offer.name),
    hours: weekdays.flatMap(day => {
      const ranges = suppliedHours[day]
      return Array.isArray(ranges) ? [{ day, ranges: ranges.filter((range): range is string =>
        typeof range === 'string' && /^\d{2}:\d{2}-\d{2}:\d{2}$/.test(range)) }] : []
    }),
    timeZone: text(content.timeZone, 80),
    email: /^[^\s@]+@[^\s@]+$/.test(email) ? email : '',
    phone: text(content.phone, 40),
    website: publicWebsite(content.website),
  }
  if (!profile.about && !profile.offers.length && !profile.hours.length
    && !profile.email && !profile.phone && !profile.website) return

  // The installer owns this record, with no operational command or owner signature.
  // Another isolate, a retry or later answers must leave the saved profile alone.
  await DB.prepare(
    "INSERT INTO larder_company_profile (singleton, profile, source, applied_at) VALUES (1, ?, 'rer setup', ?) ON CONFLICT (singleton) DO NOTHING",
  ).bind(JSON.stringify(profile), new Date().toISOString()).run()
}

export async function readCompanyProfile(db: D1Database): Promise<CompanyProfile | null> {
  const row = await db.prepare('SELECT profile FROM larder_company_profile WHERE singleton = 1').first<{ profile: string }>()
  return row === null ? null : JSON.parse(row.profile)
}

export async function hasCompanyProfile(db: D1Database): Promise<boolean> {
  return await db.prepare('SELECT 1 FROM larder_company_profile WHERE singleton = 1').first() !== null
}
