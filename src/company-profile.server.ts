import type { CompanyProfile } from './company-setup'

export type WorkspaceCompanyProfile = Pick<CompanyProfile, 'name' | 'about' | 'offers' | 'publicPage'>

export async function saveCompanyProfile(db: D1Database, profile: CompanyProfile) {
  // Another isolate, a retry or later answers must leave the saved profile alone.
  await db.prepare(
    "INSERT OR IGNORE INTO larder_company_profile (singleton, profile, source, applied_at) VALUES (1, ?, 'rer setup', ?)",
  ).bind(JSON.stringify(profile), new Date().toISOString()).run()
}

export async function withdrawCompanyQuotePage(db: D1Database) {
  await db.prepare(
    "UPDATE larder_company_profile SET profile = json_set(profile, '$.publicPage', json('false')) WHERE singleton = 1 AND json_extract(profile, '$.publicPage') = 1",
  ).run()
}

export async function readCompanyProfile(db: D1Database): Promise<CompanyProfile | null> {
  const row = await db.prepare('SELECT profile FROM larder_company_profile WHERE singleton = 1').first<{ profile: string }>()
  return row === null ? null : JSON.parse(row.profile)
}

export async function readWorkspaceCompanyProfile(db: D1Database): Promise<WorkspaceCompanyProfile | null> {
  const profile = await readCompanyProfile(db)
  if (!profile) return null
  const { name, about, offers, publicPage } = profile
  return { name, about, offers, publicPage }
}
