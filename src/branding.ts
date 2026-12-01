import { ink } from './base/theme-frame'
import config from './branding.json'

const installation: { name: string; primaryColor: string; stockIntro?: string; categoryLabel?: string } = config
export const branding = {
  name: installation.name,
  primaryColor: installation.primaryColor,
  stockIntro: installation.stockIntro ?? 'Every quantity is the sum of its recorded movements. Reserved stock cannot be moved or sold twice.',
  categoryLabel: installation.categoryLabel ?? 'Category',
}
export const installationThemePath = '/installation-theme.css'

export function installationTheme(request: Request): Response | null {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null
  const color = branding.primaryColor
  if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error('The installation brand colour must be #rrggbb.')
  const css = `@import url('/rer-theme.css');\n:root{--rer-accent:${color};--rer-accent-text:${ink(color)};--rer-focus:${color}}\n`
  return new Response(request.method === 'HEAD' ? null : css, { headers: {
    'content-type': 'text/css; charset=utf-8',
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
  } })
}
