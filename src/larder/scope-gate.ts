// GOV-015 GOV-016: refuse, before any handler runs, a door a member's custom role removed or one that needs a restricted
// cost or wage field. Nothing about a restricted value is echoed back.
import { forbidden } from './problem'
import type { Actor } from './model'
import { isScoped, scopeOf } from './scope'
import { costDoors, offersCost } from './scope-cost'

export const canReadSupplierReplies = (actor: Actor) => !actor.agentDoor && !isScoped(actor) && ['owner', 'manager', 'buyer'].includes(actor.role)

export function gateCommand(actor: Actor, type: string, payload: unknown) {
  if (type.startsWith('so.allocation') && actor.role !== 'owner') forbidden('Only the owner reviews and approves sales reservation splits pending policy approval.')
  if (type.startsWith('batch.') && !((['batch.plan', 'batch.review', 'batch.void'].includes(type) ? ['owner', 'manager', 'accounts', 'planner'] : ['owner']).includes(actor.role))) forbidden('Only the owner approves and posts batch allocations or releases output.')
  const scope = scopeOf(actor)
  if (type === 'so.confirm' && (payload as { optionId?: unknown })?.optionId !== undefined && scope.removed.includes('wo.release')) {
    forbidden('Your custom role does not allow releasing the work required by this quote.')
  }
  if (type.startsWith('po.reply.')) {
    if (!canReadSupplierReplies(actor)) forbidden('Only a buyer or manager with company-wide access may review supplier replies.')
    if (type === 'po.reply.approve' && scope.removed.includes('po.confirm')) forbidden('Your custom role does not allow supplier confirmation.')
  }
  if (type === 'so.importChannel' && (!['owner', 'manager', 'sales'].includes(actor.role) || scope.locations !== null || scope.removed.includes('so.confirm'))) forbidden('Importing channel orders requires company-wide sales confirmation authority.')
  if (scope.removed.includes(type)) forbidden('Your custom role does not include this approval.')
  if (scope.costs && (costDoors.test(type) || offersCost(payload))) forbidden('This door needs cost or wage fields your account is restricted from.')
  if (type.startsWith('import.')) {
    const permitted = type === 'import.preview' ? ['owner', 'manager', 'agent'] : ['owner', 'manager']
    if (scope.locations !== null || !permitted.includes(actor.role)) forbidden('Move-in needs a permitted role and access to all locations.')
  }
  if (type.startsWith('cutover.') && isScoped(actor)) forbidden('Cutover compares the full company inventory and its costs.')
}
