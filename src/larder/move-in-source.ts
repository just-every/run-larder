import type { Row } from './model'

export const moveInKits = ['odoo', 'katana'] as const
export type MoveInKit = typeof moveInKits[number]

export function fromSource(row: Row, kit: MoveInKit, sourceId: string) {
  return row.sourceId === sourceId && (row.sourceKit ?? 'odoo') === kit
}
