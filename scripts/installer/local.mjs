import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { operatorInstaller, developmentTarget, previewTarget } from '@runeditrun/rer/operator-installer';
import { selectLocalState } from '@runeditrun/rer/local/state';
import { commandAdapter as createCommandAdapter } from '@runeditrun/rer/adapter';
import { ownerDeploy } from '@runeditrun/rer/deploy';
import { localPortability } from '@runeditrun/rer/portability';
import * as model from './ui/seed.mjs';
import { portabilityPolicy } from './portability-policy.mjs';
import { verificationTarget } from './verification.mjs';

export { selectLocalState };
const lifecycle = operatorInstaller({
 database: 'foundation', features: model.features,
 async prepare(context) {
  const { root, input, store } = context;
  // export and import run prepare without answers; the saved branding stays.
  if (input.APP_NAME === undefined && input.PRIMARY_COLOR === undefined) return;
  await store.step('Saving application branding');
  const { APP_NAME, ...runtimeInputs } = input;
  await writeFile(join(root, 'src/branding.json'), JSON.stringify({ name: APP_NAME, primaryColor: input.PRIMARY_COLOR }, null, 2) + '\n');
  // Larder reads its public name from this JSON, including embedded quotes.
  // Only pass runtime settings on to the private dotenv writer.
  context.input = runtimeInputs;
 },
});
export const adapter = lifecycle;
export const { install } = lifecycle;
const deploy = ownerDeploy('deploy.json', lifecycle);
export const commandAdapter = createCommandAdapter(lifecycle, {
 dev: developmentTarget, preview: previewTarget, verify: verificationTarget(), deploy: Object.assign(async context => {
  context.store.report('Hosting fees: Cloudflare may charge for Workers requests, compute, D1 storage and queries, and custom domains under your account plan. Review your Cloudflare pricing before deployment. Larder charges no hosting entitlement, seat or upgrade fee.');
  return deploy(context);
 }, deploy),
 mailOffSignIn: 'rer signin',
 portability: localPortability({ database: 'foundation', policy: portabilityPolicy, transient: ['local runtime caches and logs'] }),
 setup: { manifestFile: 'rer-setup.json' }, browserModule: 'scripts/installer/ui/seed.mjs',
 // The run site (rer build --site, rer deploy --site, RER_SITE): the landing, /run and the docs
 // from docs/*.md, written to an ignored folder; its domain is in deploy-site.json.
 site: { entry: 'src/site/pages.tsx', output: 'dist/site', declaration: 'deploy-site.json', config: 'vite.site.config.ts' },
 // Local dev identity: the local-only Worker entry, the build output rer build
 // scans for the dev layer.
 devIdentity: { entry: 'src/server.dev.ts', output: ['dist'] },
 localOnlyKeys: ['RER_DEV_ORIGIN', 'RER_DEV_IDENTITY'],
 product: model.product.name, input: { names: { email: 'OWNER_EMAIL', name: 'displayName' }, async defaults(root) { const { readFile } = await import('node:fs/promises'); const branding = JSON.parse(await readFile(join(root, 'src/branding.json'), 'utf8')); return { APP_NAME: branding.name, PRIMARY_COLOR: branding.primaryColor }; } },
});
