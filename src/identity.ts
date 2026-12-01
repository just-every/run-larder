// The published seed site. Installed instances use installation-brand.ts.
import type { EditionIdentity } from './base/identity'
import site from '../deploy-site.json'

export const identity: EditionIdentity = {
  product: 'Larder',
  deployment: 'Larder',
  purpose: '{deployment} runs this workshop\'s orders, stock, purchasing, production and accountant handoff.',
  tagline: 'Promise dates you can keep. Free, open source manufacturing for US makers.',
  signInPath: '/signin',
  // The run site `rer deploy --site` publishes (deploy-site.json).
  runSite: `https://${site.domain}`,
  // An installed instance serves the Lobby at /.
  installedHome: 'lobby',
  theme: '/rer-theme.css',
  mark: '/brand/mark.svg',
  band: '/site/hero-1536.webp',
  fonts: '/fonts/fonts.css',
  accentColor: '#E5261F',
}
