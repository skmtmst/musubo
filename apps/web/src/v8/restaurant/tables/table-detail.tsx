'use client'
import { useRef, useState } from 'react'
import { X } from 'lucide-react'
import { floorBoxCorners, restaurantChairPositions, type RestaurantFloor } from '@line-crm/shared'
import { ApiError } from '@/lib/api/transport/errors'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import { reservationBoardApi } from '@/lib/api/helpers/reservation-board'
import { restaurantTestApi, type RestaurantTable } from '@/lib/restaurant-test-api'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import Button from '@/components/shared/button'
import { DetailFacts, DetailPreview } from '@/components/shared/detail-content'
import { Field } from '@/components/shared/form-controls'
import IconButton from '@/components/shared/icon-button'
import Notice from '@/components/shared/notice'
import { planFloorTables } from '@/components/shared/restaurant-floor-placement'
import TablePenEditor, { chairPreviewSummary, resolvedChairSideForSave, type Draft } from '@/components/shared/restaurant-table-pen-editor'
import Select from '@/components/shared/select'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import type { RestaurantV8Context } from '@/v8/restaurant/booking-kit/public/shell/index'
import { capacityErrorsAfter, changedDraftKeys, currentJoin, draftOfTable, joinChoices, newJoinGroup, tableChanges, tableDraftErrors, tableSize, type DraftErrors } from './table-draft'

type Edit = { id: string; base: Draft; baseJoin: string; draft: Draft; join: string }
type Options = {
  table: RestaurantTable | undefined
  rows: RestaurantTable[]
  floors: RestaurantFloor[]
  accountId: string | null
  /** 変えてよい人で、画面の卓が選んだアカウントの最新の物である時だけ true。 */
  canSave: () => boolean
  busy: boolean
  mutate: RestaurantV8Context['mutate']
  /** 受付を停止中にした時に、先の予約を確かめる窓へ進む。changed はほかの変更を保存した後か。 */
  onStop: (table: RestaurantTable, changed: boolean) => void
}

/** 移す先で卓を置く場所。置けない時は、画面に出す理由を返す。 */
function planMove(source: RestaurantFloor | undefined, target: RestaurantFloor | undefined, tableId: string, next: Draft, body: ReturnType<typeof tableChanges>) {
  if (!target) return '移す先の階・エリアを選び直してください。'
  if (target.tables.length >= 200) return '1つの階・エリアに置ける卓は200卓までです。'
  const placed = source?.tables.find(item => item.id === tableId), size = 'width' in body || !placed ? tableSize(next) : { width: placed.width, height: placed.height }
  const corners = floorBoxCorners({ x: 0, y: 0, ...size, rotation: 'rotation' in body ? 0 : placed?.rotation ?? 0 })
  const xs = corners.map(point => point.x), ys = corners.map(point => point.y)
  const width = Math.ceil(Math.max(...xs) - Math.min(...xs)), height = Math.ceil(Math.max(...ys) - Math.min(...ys))
  const plan = planFloorTables(target, 1, width, height)
  if (!plan) return '移す先の階・エリアに空いている場所がありません。'
  return { plan, offset: { x: Math.round((width - size.width) / 2), y: Math.round((height - size.height) / 2) } }
}

/** 座席図で選んだ卓の変更。変えるまでは保存済みの値をそのまま見せる。 */
export function useTableDetail({ table, rows, floors, accountId, canSave, busy, mutate, onStop }: Options) {
  const saveErrors = useSaveFormErrors()
  const [edit, setEdit] = useState<Edit | null>(null)
  const [errors, setErrors] = useState<DraftErrors>({})
  const [failure, setFailure] = useState<{ text: string; stale: boolean } | null>(null)
  const form = useRef<HTMLFormElement>(null)
  const saved = table ? draftOfTable(table) : null
  const savedJoin = table ? currentJoin(rows, table) : ''
  const active = table && edit?.id === table.id ? edit : null
  const draft = active?.draft ?? saved, join = active?.join ?? savedJoin
  const dirty = Boolean(active && (changedDraftKeys(active.base, active.draft).size > 0 || active.join !== active.baseJoin))
  const reset = () => { setEdit(null); setErrors({}); setFailure(null); saveErrors.reset() }
  const guard = useUnsavedGuard({ dirty, busy: busy && dirty, subject: '卓の詳細の変更', onDiscard: reset })
  const update = (next: Partial<Pick<Edit, 'draft' | 'join'>>) => {
    if (!table || !saved || !draft) return
    setEdit({ id: table.id, base: active?.base ?? saved, baseJoin: active?.baseJoin ?? savedJoin, draft, join, ...next })
  }
  // 別の階・エリアの卓とはつなげないので、階を変えたらつながりを外す。
  const change = (next: Draft) => update({ draft: next, ...(draft && next.floorId !== draft.floorId ? { join: next.floorId === saved?.floorId ? savedJoin : '' } : {}) })
  const changeCapacity = (field: 'minCapacity' | 'maxCapacity', value: string) => {
    if (!draft) return
    const next = { ...draft, [field]: value }
    change(next)
    setErrors(current => capacityErrorsAfter(current, next))
  }
  const save = async () => {
    if (!table || !active || !dirty || !accountId || busy || !canSave()) return
    const { base, draft: next } = active
    setFailure(null)
    const found = tableDraftErrors(next, floors)
    setErrors(found)
    if (Object.keys(found).length) {
      requestAnimationFrame(() => { const field = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]'); field?.focus(); field?.scrollIntoView?.({ block: 'center' }) })
      return
    }
    if (rows.some(row => row.id !== table.id && row.code.trim() === next.code.trim())) {
      saveErrors.apply({ code: 'この卓番はすでに使われています。別の卓番を入力してください。' })
      return
    }
    const source = floors.find(floor => floor.id === saved!.floorId), target = floors.find(floor => floor.id === next.floorId)
    const body = tableChanges(base, next), moving = next.floorId !== base.floorId, joining = active.join !== active.baseJoin
    const stopping = base.isActive && !next.isActive
    if (!Object.keys(body).length && !moving && !joining) {
      // 受付の停止だけなら、先の予約を確かめる窓で決めるまで卓を変えない。
      reset()
      if (stopping) onStop(table, false)
      return
    }
    const move = moving ? planMove(source, target, table.id, next, body) : null
    if (typeof move === 'string') {
      setFailure({ text: move, stale: false })
      return
    }
    const work = async () => {
      // 座席図を保存した直後は、卓の一覧が持つ版の方が古い。
      let version = Math.max(source?.version ?? 1, table.floor_version ?? 1), targetVersion = target?.version ?? version
      const layout: Record<string, unknown> = {}
      if (moving && target && move) {
        const { plan, offset } = move
        if (plan.width !== target.width || plan.height !== target.height) {
          await reservationBoardApi.saveFloor(accountId, { ...target, width: plan.width, height: plan.height, expectedVersion: targetVersion })
          targetVersion += 1
        }
        Object.assign(layout, { floorId: target.id, expectedTargetVersion: targetVersion, floorX: plan.tables[0].x + offset.x, floorY: plan.tables[0].y + offset.y })
      }
      if (joining || (moving && table.join_group)) {
        const [kind, id] = active.join.split(/:(.*)/s)
        if (kind === 'group') layout.joinGroup = id
        else if (kind === 'table') {
          // 相手の卓を先に組へ入れる。続きに失敗しても、1卓だけの組はつながっていない扱いになる。
          layout.joinGroup = newJoinGroup(rows)
          await restaurantTestApi.updateTable(accountId, id, { joinGroup: layout.joinGroup, expectedVersion: moving ? targetVersion : version })
          if (moving) layout.expectedTargetVersion = targetVersion + 1
          else version += 1
        } else layout.joinGroup = null
      }
      await restaurantTestApi.updateTable(accountId, table.id, { ...body, ...layout, expectedVersion: version })
    }
    try {
      if (!await mutate(work, '卓を更新しました。', { rethrow: () => true })) return
    } catch (cause) {
      if (!saveErrors.capture(cause)) setFailure({ text: japaneseDetailOf(cause) || '卓を保存できませんでした。', stale: cause instanceof ApiError && cause.status === 409 })
      return
    }
    reset()
    if (stopping) onStop(table, true)
  }
  return { saveErrors, table, draft, join, dirty, errors, failure, form, guard, change, changeCapacity, changeJoin: (value: string) => update({ join: value }), save, reset }
}

const SMOKING = { non_smoking: '禁煙', smoking: '喫煙', heated_tobacco: '加熱式たばこのみ' }
const PARTITION = { open: 'オープン', semi_private: '半個室', private: '個室' }
const SEAT: Record<string, string> = { table: 'テーブル', counter: 'カウンター', private_room: '個室', terrace: 'テラス', horigotatsu: '掘りごたつ', zashiki: '座敷' }

/** 座席図の右の「卓の詳細」。変える権限が無い人には、値だけを見せる。 */
export function TableDetail({ detail, rows, floors, canEdit, busy, onClose, onReload }: {
  detail: ReturnType<typeof useTableDetail>
  rows: RestaurantTable[]
  floors: RestaurantFloor[]
  canEdit: boolean
  busy: boolean
  onClose: () => void
  onReload: () => void
}) {
  const { table, draft, guard } = detail
  const leave = <UnsavedLeaveDialog open={guard.leaveTarget !== null} action={guard.leaveTarget?.kind === 'action' ? guard.leaveTarget.intent : undefined} onConfirm={guard.confirmLeave} onCancel={guard.cancelLeave} busy={busy} subject="卓の詳細の変更" />
  if (!table || !draft) return <><DetailPreview title="卓の詳細"><p className="text-body">{canEdit ? '卓を押すと、ここで名前・人数・椅子の位置を変えられます。' : '卓を押すと、ここで名前・人数・椅子の位置を確かめられます。'}</p></DetailPreview>{leave}</>
  const choices = joinChoices(rows, table.id, draft.floorId)
  const close = <IconButton aria-label="卓の詳細を閉じる" title="閉じる" size="compact" onClick={() => guard.guarded(onClose, 'close')}><X size={16} aria-hidden="true" /></IconButton>
  if (!canEdit) {
    const chairs = restaurantChairPositions({ capacity: Number(draft.maxCapacity), shape: draft.seatType === 'counter' ? 'counter' : draft.shape, orientation: draft.orientation, arrangement: draft.chairArrangement, side: resolvedChairSideForSave(draft) ?? undefined }).length
    return <DetailPreview title="卓の詳細" description={`${table.code}・${table.label}`} headerActions={close}>
      <DetailFacts title="基本情報" rows={[
        { id: 'code', label: '卓番', value: table.code },
        { id: 'label', label: '表示名', value: table.label },
        { id: 'capacity', label: '人数', value: `${table.min_capacity}〜${table.max_capacity}名` },
        { id: 'floor', label: '階・エリア', value: floors.find(floor => floor.id === draft.floorId)?.name ?? '—' },
        { id: 'active', label: '予約受付', value: draft.isActive ? '受付中' : '停止中' },
      ]} />
      <DetailFacts title="椅子と席の条件" rows={[
        { id: 'chairs', label: '椅子の位置と数', value: chairPreviewSummary(draft, chairs) },
        { id: 'seat', label: '席タイプ', value: SEAT[draft.seatDetailType] ?? draft.seatDetailType },
        { id: 'smoking', label: '禁煙・喫煙', value: SMOKING[draft.smokingPolicy] },
        { id: 'partition', label: '間仕切り', value: PARTITION[draft.partition] },
        { id: 'shoes', label: '土足', value: draft.shoesAllowed ? '土足可' : '土足不可' },
        { id: 'join', label: 'つながる卓', value: detail.join ? choices.find(choice => choice.value === detail.join)?.label ?? '—' : 'なし' },
      ]} />
      {leave}
    </DetailPreview>
  }
  return <SaveErrorScope errors={detail.saveErrors}>
    <DetailPreview title="卓の詳細" description={`${table.code}・${table.label}`} headerActions={close} actions={{
      secondary: <Button type="button" disabled={!detail.dirty || busy} onClick={detail.reset}>変更をやめる</Button>,
      primary: <Button type="submit" form="table-detail" variant="primary" disabled={!detail.dirty || busy} busy={busy && detail.dirty} busyLabel="保存しています…">変更を保存</Button>,
    }}>
      {detail.failure ? <Notice tone="danger" role="alert" action={detail.failure.stale ? <Button type="button" variant="text" size="inline" disabled={busy} onClick={onReload}>最新を読み込む</Button> : undefined}>{detail.failure.text}</Notice> : null}
      <form id="table-detail" ref={detail.form} noValidate onSubmit={event => { event.preventDefault(); void detail.save() }}>
        <TablePenEditor layout="panel" draft={draft} onChange={detail.change} floors={floors} errors={detail.errors} onCapacity={detail.changeCapacity} count={1} onCount={() => {}} canBatch={false}
          conditionExtra={<Field label="つながる卓"><SaveErrorField names={['joinGroup', 'join_group']}><Select aria-label="つながる卓" size="full" value={detail.join} onChange={detail.changeJoin} options={choices} /></SaveErrorField></Field>} />
      </form>
    </DetailPreview>
    {leave}
  </SaveErrorScope>
}
