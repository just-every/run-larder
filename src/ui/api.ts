import { useCallback, useEffect, useRef, useState } from 'react'
import type { WorkspaceCompanyProfile } from '../company-profile.server'
import type { Scope } from '../larder/scope'
import { minus, plus, positive } from './format'

export type Rec = { id: string; version: number; [key: string]: any }
type SalesInvoiceStatus = { status?: string; canInvoiceAll?: boolean; lines?: { lineId: string; available?: string; invoiced?: string }[] }
export type LarderState = {
  version: number
  actor: { id: string; name: string; role: string; scope?: Scope }
  companyProfile: WorkspaceCompanyProfile | null
  salesInvoices?: Record<string, SalesInvoiceStatus | string>
  [key: string]: any
}
export type Run = (type: string, payload: object) => Promise<any | false>

type Reply = { ok: true; result: any; version: number } | { ok: false; error: { code: string; message: string; details?: unknown } }
const object = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v)
function reply(v: unknown): Reply {
  if (object(v) && v.ok === true && 'result' in v) return v as Reply
  if (object(v) && v.ok === false && object(v.error) && typeof v.error.message === 'string') return v as Reply
  throw new Error('The server response did not confirm the outcome.')
}

// Loads the operational state and sends commands with a durable identity: a
// lost response is retried with the same identity, which can never apply twice.
export function useLarder() {
  const [state, setState] = useState<LarderState | null>(null)
  const [error, setError] = useState(''), [details, setDetails] = useState<unknown>(null), [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false), [loadedAt, setLoadedAt] = useState<Date | null>(null)
  const pending = useRef<{ signature: string; commandId: string } | null>(null), flight = useRef(false)
  const reads = useRef(0)
  const refresh = useCallback(async () => {
    // The first load matches the document's preload of the same request; later loads always go to the server.
    const read = ++reads.current
    try {
      const res = await fetch('/api/larder/state', read > 1 ? { credentials: 'same-origin', cache: 'no-store' } : { credentials: 'same-origin' })
      if (res.status === 401) { window.location.href = '/signin?returnTo=%2Fapp'; return }
      const body: any = await res.json()
      if (read !== reads.current) return
      if (!res.ok) throw new Error(body?.error?.message ?? 'Records could not load.')
      setState(body); setLoadedAt(new Date())
    } catch (e) {
      if (read === reads.current) throw e
    }
  }, [])
  const load = useCallback(() => {
    // A command already refreshes its own result. Otherwise keep the previous
    // visit's quantities and controls off screen until the new read succeeds.
    if (flight.current) return
    setState(null); setLoadedAt(null); setError(''); setDetails(null)
    refresh().catch(e => setError(e.message))
  }, [refresh])
  useEffect(load, [load])
  const run: Run = async (type, payload) => {
    if (flight.current) return false
    flight.current = true; setBusy(true); setError(''); setDetails(null); setNotice('')
    const signature = JSON.stringify({ type, payload })
    if (pending.current?.signature !== signature) pending.current = { signature, commandId: crypto.randomUUID() }
    try {
      const res = await fetch('/api/larder/commands', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ commandId: pending.current.commandId, type, payload }) })
      const body = reply(await res.json())
      if (!body.ok) {
        if (!['UNCONFIRMED', 'BUSY', 'IMPORT_PUBLICATION'].includes(body.error.code)) pending.current = null
        setError(body.error.message); setDetails(body.error.details ?? null)
        await refresh().catch(() => {})
        return false
      }
      pending.current = null
      setNotice('Saved.')
      await refresh().catch(() => setError('Saved, but records could not reload. Reload before the next action.'))
      return body.result
    } catch (e) {
      setError(`${e instanceof Error ? e.message : 'Connection interrupted'} Try the same action again; it will not be applied twice.`)
      return false
    } finally { flight.current = false; setBusy(false) }
  }
  return { state, run, refresh, load, error, details, notice, busy, setNotice, loadedAt }
}

export const rows = (s: LarderState, key: string): Rec[] => Array.isArray(s[key]) ? s[key] : []
export function spareNow(availability: { available: string; unreservedDemand: string }) {
  const spare = minus(availability.available, availability.unreservedDemand)
  return positive(spare) ? spare : '0'
}

// Both the order screen and the wave form pick from the same remaining
// reservation. Count each parcel once, at its current stage and shelf.
export function pickBalances(s: LarderState, reservations: Rec[]) {
  const parcels = new Map<string, { picked: string; packed: string }>()
  for (const shipment of rows(s, 'shipments')) {
    const stage: string = shipment.status
    if (stage !== 'picked' && stage !== 'packed') continue
    for (const line of shipment.lines) {
      const key = `${shipment.orderId}:${line.lineId}:${line.locationId}`
      const totals = parcels.get(key) ?? { picked: '0', packed: '0' }
      totals[stage] = plus(totals[stage], line.quantity)
      parcels.set(key, totals)
    }
  }
  return reservations.map(r => {
    const { picked, packed } = parcels.get(`${r.demandId}:${r.lineId}:${r.locationId}`) ?? { picked: '0', packed: '0' }
    const left = minus(r.quantity, plus(picked, packed))
    return { r, picked, packed, toPick: positive(left) ? left : '0' }
  })
}
export type PickBalance = ReturnType<typeof pickBalances>[number]

export const byId = (s: LarderState, key: string, id: unknown) => rows(s, key).find(r => r.id === id)
export const itemName = (s: LarderState, id: unknown) => {
  const item = byId(s, 'items', id)
  if (!item) return 'Removed item'
  const variant = Object.values(item.attributes ?? {}).join(', ')
  return variant ? `${item.name} (${variant})` : item.name
}
export const sku = (s: LarderState, id: unknown) => byId(s, 'items', id)?.sku ?? ''
export const unitOf = (s: LarderState, id: unknown) => byId(s, 'items', id)?.baseUnit ?? ''
export const partyName = (s: LarderState, id: unknown) => byId(s, 'parties', id)?.name ?? 'Removed contact'
export const locationName = (s: LarderState, id: unknown) => byId(s, 'locations', id)?.name ?? 'Removed location'
export const personName = (s: LarderState, id: unknown) => rows(s, 'people').find(p => p.id === id)?.name ?? 'Former team member'
export const can = (s: LarderState, roles: string[]) => s.actor.role === 'owner' || roles.includes(s.actor.role)
