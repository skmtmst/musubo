'use client'

import { useEffect, useRef, useState } from 'react'
import { ApiError } from '@/lib/api'
import { datetimeLocalJstToUtcIso } from '@/lib/jst-datetime'
import { restaurantTestApi, type RestaurantReservation, type RestaurantSeatAvailability, type RestaurantTable } from '@/lib/restaurant-test-api'
import { Field, FieldError } from '@/components/shared/form-controls'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import { DialogNote } from '../booking-kit/public/parts/index'

type Slot = { tableId: string; startsAt: string; endsAt: string; guestCount: string }
type Conflict = { generation: number; tables: RestaurantSeatAvailability['tables'] | null; failed: boolean; changed?: boolean }

/** 名前などの入力は保ち、席の条件が変わった後の古い応答だけを捨てる。 */
export function useTableConflict(accountId: string, reservation: RestaurantReservation | null, slot: Slot, allowed: boolean) {
  const context = JSON.stringify([accountId, reservation?.store_id, reservation?.id, reservation?.customer_version, allowed])
  const key = JSON.stringify([context, slot.tableId, slot.startsAt, slot.endsAt, slot.guestCount])
  const scope = useRef({ key, context, generation: 0, contextGeneration: 0 })
  if (scope.current.key !== key) scope.current = { key, context, generation: scope.current.generation + 1, contextGeneration: scope.current.contextGeneration + Number(scope.current.context !== context) }
  const [conflict, setConflict] = useState<Conflict | null>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; scope.current.generation += 1 } }, [])
  const state = conflict?.generation === scope.current.generation && allowed ? conflict : null
  return {
    state, active: state !== null && !state.changed,
    capture() {
      const { generation, contextGeneration } = scope.current
      setConflict(null)
      return async (error: unknown) => {
        if (!(error instanceof ApiError) || error.status !== 409 || error.code !== 'table_conflict') return false
        const current = () => mounted.current && generation === scope.current.generation
        const changedInput = () => {
          if (mounted.current && allowed && contextGeneration === scope.current.contextGeneration) setConflict({ generation: scope.current.generation, tables: null, failed: false, changed: true })
        }
        if (!reservation || !allowed) return true
        if (!current()) { changedInput(); return true }
        setConflict({ generation, tables: null, failed: false })
        try {
          const response = await restaurantTestApi.seatAvailability(accountId, {
            storeId: reservation.store_id, startsAt: datetimeLocalJstToUtcIso(slot.startsAt), endsAt: datetimeLocalJstToUtcIso(slot.endsAt),
            guestCount: Number(slot.guestCount), excludeReservationId: reservation.id,
          })
          if (!response?.success || !Array.isArray(response.data?.tables)) throw new Error('Invalid seat availability')
          if (current()) setConflict({ generation, tables: response.data.tables, failed: false })
          else changedInput()
        } catch {
          if (current()) setConflict({ generation, tables: null, failed: true })
          else changedInput()
        }
        return true
      }
    },
  }
}

export function TableConflictChoices({ state, tables, tableId, onSelect }: {
  state: Conflict | null; tables: RestaurantTable[]; tableId: string; onSelect: (id: string) => void
}) {
  if (!state) return null
  if (state.changed) return <Notice tone="danger" role="alert" message="保存できませんでした。変更した入力内容で、もう一度保存してください。" />
  const label = (id: string) => { const table = tables.find(t => t.id === id); return table ? `${table.code}・${table.label}` : null }
  return <>
    <FieldError id="rs-table-conflict">{`${tables.find(t => t.id === tableId)?.code ?? '選択した卓'}（結合卓を含む）は、この時間に別の予約・押さえと重なっています`}</FieldError>
    {state.tables !== null ? <Field label="空いている卓" optional={false}>
      {state.tables.length ? state.tables.map(t => <Button key={t.id} type="button" onClick={() => onSelect(t.id)}>{t.tableIds?.length ? t.tableIds.map(label).every(Boolean) ? t.tableIds.map(label).join('＋') : t.label : label(t.id) ?? t.label}</Button>) : 'この時間に空いている卓はありません'}
    </Field> : <DialogNote>{state.failed ? '空いている卓を読み込めませんでした。もう一度保存してください。' : '空いている卓を確認しています。'}</DialogNote>}
  </>
}
