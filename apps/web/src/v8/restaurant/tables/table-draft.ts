import type { RestaurantFloor } from '@line-crm/shared'
import type { RestaurantTable } from '@/lib/restaurant-test-api'
import { resolvedChairSideForSave, usesChairArrangement, type Draft } from '@/components/shared/restaurant-table-pen-editor'
import { tableRequirements } from './requirements'

export type DraftErrors = Partial<Record<keyof Draft, string>>

/** 保存済みの卓を、変更する欄の値にする。 */
export function draftOfTable(table: RestaurantTable): Draft {
  return {
    code: table.code, label: table.label, seatType: table.seat_type,
    minCapacity: String(table.min_capacity), maxCapacity: String(table.max_capacity),
    floorX: String(table.floor_x), floorY: String(table.floor_y), joinGroup: table.join_group || '', floorId: table.floor_id ?? 'floor-' + table.store_id,
    shape: table.shape === 'circle' ? 'circle' : table.shape === 'long' ? 'long' : 'rectangle',
    orientation: (table.height ?? 64) > (table.width ?? 80) ? 'vertical' : 'horizontal',
    smokingPolicy: table.smoking_policy ?? 'non_smoking', partition: table.partition_type ?? 'open', shoesAllowed: table.shoes_allowed !== 0, isActive: !!table.is_active, visibleOnMap: table.visible_on_map !== 0,
    chairArrangement: table.shape === 'circle' && !table.chair_side ? 'all' : table.chair_arrangement ?? 'both', chairSide: table.chair_side ?? null,
    seatDetailType: (table.seat_detail_type ?? table.seat_type) as Draft['seatDetailType'],
  }
}

/** 卓を作る窓・変更する窓・卓の詳細で同じ入力の検査を使う。 */
export function tableDraftErrors(draft: Draft, floors: RestaurantFloor[]): DraftErrors {
  const errors: DraftErrors = {}
  if (tableRequirements.draft_code.check(draft.code.trim()) !== null) errors.code = '卓番を入れてください。'
  if (tableRequirements.draft_label.check(draft.label) !== null) errors.label = '表示名を入れてください。'
  if (!draft.floorId || (floors.length > 0 && !floors.some(floor => floor.id === draft.floorId))) errors.floorId = '階・エリアを選んでください。'
  const min = Number(draft.minCapacity), max = Number(draft.maxCapacity)
  if (!Number.isInteger(min) || min < 1) errors.minCapacity = '最小人数は1以上の整数にしてください。'
  if (!Number.isInteger(max) || max < min || max < 1) errors.maxCapacity = '最大人数は最小人数以上の整数にしてください。'
  return errors
}

/** 表示中の人数の理由のうち、今の値に当てはまらない物を外す。新しい理由は足さない。 */
export function capacityErrorsAfter(errors: DraftErrors, draft: Draft): DraftErrors {
  const next = { ...errors }, min = Number(draft.minCapacity), max = Number(draft.maxCapacity)
  if (errors.minCapacity && Number.isInteger(min) && min >= 1) delete next.minCapacity
  if (errors.maxCapacity && Number.isInteger(max) && max >= min && max >= 1) delete next.maxCapacity
  return next
}

/** 卓の形と向きから決まる、座席図に置く大きさ。 */
export function tableSize(draft: Pick<Draft, 'shape' | 'orientation' | 'seatType'>) {
  const vertical = draft.orientation === 'vertical'
  return {
    width: draft.shape === 'long' ? (vertical ? 64 : 120) : draft.seatType === 'counter' && vertical ? 64 : 80,
    height: draft.shape === 'long' ? (vertical ? 120 : 64) : draft.seatType === 'counter' && !vertical ? 64 : 80,
  }
}

const KEYS = ['code', 'label', 'minCapacity', 'maxCapacity', 'floorId', 'seatType', 'seatDetailType', 'shape', 'orientation', 'smokingPolicy', 'partition', 'shoesAllowed', 'visibleOnMap', 'chairArrangement', 'chairSide', 'isActive'] as const
export const changedDraftKeys = (base: Draft, draft: Draft) => new Set<keyof Draft>(KEYS.filter(key => base[key] !== draft[key]))

/** 卓の詳細で変えた項目だけを送る形。ほかの人が変えた項目は上書きしない。階の移動と受付の停止は呼ぶ側で扱う。 */
export function tableChanges(base: Draft, draft: Draft): Record<string, unknown> {
  const changed = changedDraftKeys(base, draft), has = (...keys: (keyof Draft)[]) => keys.some(key => changed.has(key))
  return {
    ...(has('code') ? { code: draft.code.trim() } : {}),
    ...(has('label') ? { label: draft.label } : {}),
    ...(has('minCapacity', 'maxCapacity') ? { minCapacity: Number(draft.minCapacity), maxCapacity: Number(draft.maxCapacity) } : {}),
    ...(has('seatType', 'seatDetailType') ? { seatType: draft.seatType, seatDetailType: draft.seatDetailType } : {}),
    ...(has('shape', 'orientation') || (base.seatType === 'counter') !== (draft.seatType === 'counter') ? { shape: draft.seatType === 'counter' ? 'counter' : draft.shape, ...tableSize(draft), rotation: 0 } : {}),
    ...(has('smokingPolicy') ? { smokingPolicy: draft.smokingPolicy } : {}),
    ...(has('partition') ? { partition: draft.partition } : {}),
    ...(has('shoesAllowed') ? { shoesAllowed: draft.shoesAllowed } : {}),
    ...(has('visibleOnMap') ? { visibleOnMap: draft.visibleOnMap } : {}),
    ...(has('chairArrangement', 'chairSide', 'seatType', 'shape') ? { chairArrangement: usesChairArrangement(draft) ? draft.chairArrangement : 'both', chairSide: resolvedChairSideForSave(draft) } : {}),
    ...(has('isActive') && draft.isActive ? { isActive: true } : {}),
  }
}

const tableFloor = (table: RestaurantTable) => table.floor_id ?? 'floor-' + table.store_id
/** つながる卓の選び方。組は2卓以上で成り立つので、1卓だけ残った組は単独の卓として扱う。 */
export function joinChoices(rows: RestaurantTable[], tableId: string, floorId: string) {
  const others = rows.filter(row => row.id !== tableId && tableFloor(row) === floorId), self = rows.find(row => row.id === tableId)
  const groups = new Map<string, RestaurantTable[]>()
  for (const row of others) if (row.join_group) groups.set(row.join_group, [...(groups.get(row.join_group) ?? []), row])
  const own = self && tableFloor(self) === floorId ? self.join_group : null
  const joined = [...groups].filter(([name, members]) => members.length > 1 || name === own)
  const inGroup = new Set(joined.flatMap(([, members]) => members.map(row => row.id)))
  return [
    { value: '', label: 'つなげない' },
    ...joined.map(([name, members]) => ({ value: `group:${name}`, label: `${members.map(row => row.code).join('・')}とつなげる` })),
    ...others.filter(row => !inGroup.has(row.id)).map(row => ({ value: `table:${row.id}`, label: `${row.code}とつなげる` })),
  ]
}
/** 今つながっている組。相手がいない組は「つなげない」と同じ。 */
export function currentJoin(rows: RestaurantTable[], table: RestaurantTable) {
  return table.join_group && rows.some(row => row.id !== table.id && tableFloor(row) === tableFloor(table) && row.join_group === table.join_group) ? `group:${table.join_group}` : ''
}
/** 店で使っていない組の名前。A・B…Z・組27… の順。 */
export function newJoinGroup(rows: RestaurantTable[]) {
  const used = new Set(rows.map(row => row.join_group))
  for (let index = 0; ; index++) {
    const name = index < 26 ? String.fromCharCode(65 + index) : `組${index + 1}`
    if (!used.has(name)) return name
  }
}
