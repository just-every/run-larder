import { createAgentDoor, type Trust } from '../modules/agent-door/index.ts'
import branding from 'virtual:larder-branding'
import type { Bindings } from '../auth.server'
import { larderPeople } from './people'
import { tools } from './tools'
import { resources } from './resources'

function trust(env: Bindings): Trust | null {
  if (![env.RER_OWNER_CLAIM_ISSUER, env.RER_OWNER_CLAIM_INSTALLATION_ID, env.RER_OWNER_CLAIM_PUBLIC_KEYS].some(Boolean)) return null
  if (!env.RER_OWNER_CLAIM_ISSUER || !env.RER_OWNER_CLAIM_INSTALLATION_ID || !env.RER_OWNER_CLAIM_PUBLIC_KEYS) throw new Error('Incomplete agent door trust')
  return { issuer: env.RER_OWNER_CLAIM_ISSUER, installationId: env.RER_OWNER_CLAIM_INSTALLATION_ID, appOrigin: env.AUTH_ORIGIN, publicKeys: JSON.parse(env.RER_OWNER_CLAIM_PUBLIC_KEYS) }
}
export { larderBusinessSettings } from './business-settings.server'
export function larderAgentDoor(env: Bindings) {
  return createAgentDoor({ seed: 'larder', name: branding.name, specialist: 'manufacturing planner', db: env.DB, origin: env.AUTH_ORIGIN, trust: trust(env),
    capabilities: ['tools', 'policy', 'pause', 'audit', 'idempotency'],
    people: larderPeople(env), tools: tools(env), resources: resources(env),
    notTools: [
      { clauses: ['LARDER-016','MOVE-001','MOVE-002','MOVE-003','MOVE-004','MOVE-005','MOVE-006','MOVE-007','MOVE-008'], reason: 'import-door' },
      { clauses: ['FLOOR-008','FLOOR-009','MOB-002'], reason: 'device' },
      { clauses: ['OPEN-001','HTTP-001','GOV-007'], reason: 'installation' },
      { clauses: ['MOB-001'], reason: 'screen' },
      { clauses: ['CONN-001','CONN-002','CONN-003','CONN-004','CONN-005','CONN-006','CONN-007','CONN-008','CONN-009','CONN-010','CONN-011','CONN-012','CONN-013','CONN-015'], reason: 'connector' },
    ],
  })
}
