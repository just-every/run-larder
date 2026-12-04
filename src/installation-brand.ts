import type { EditionIdentity } from './base/identity'
import { ink } from './base/theme-frame'
import branding from 'virtual:larder-branding'
import { identity } from './identity'

const config: { name: string; primaryColor: string; todayHeading?: string; stockIntro?: string; categoryLabel?: string; quoteFooter?: string } = branding
export const installationBrand = {
  ...config,
  stockIntro: config.stockIntro ?? 'Every quantity is the sum of its recorded movements. Reserved stock cannot be moved or sold twice.',
  categoryLabel: config.categoryLabel ?? 'Category',
}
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
