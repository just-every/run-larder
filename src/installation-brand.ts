import type { EditionIdentity } from './base/identity'
import { ink } from './base/theme-frame'
import branding from './branding.json'
import { identity } from './identity'

export const installationBrand: { name: string; primaryColor: string; todayHeading?: string } = branding
export const installationTheme = '/installation-theme.css'

export const installedIdentity: EditionIdentity = {
  ...identity,
  product: installationBrand.name,
  deployment: installationBrand.name,
  theme: installationTheme,
  accentColor: installationBrand.primaryColor,
}

export function installationThemeResponse(method: string): Response {
  if (method !== 'GET' && method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } })
  const color = installationBrand.primaryColor
  if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error('src/branding.json primaryColor must be #rrggbb.')
  const css = `@import url("/rer-theme.css");
:root{--rer-accent:${color};--rer-accent-text:${ink(color)};--rer-focus:${color}}`
  return new Response(method === 'HEAD' ? null : css, { headers: {
    'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff',
  } })
}
