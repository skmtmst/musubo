import type { RestaurantFloor } from '@line-crm/shared'

type Table = RestaurantFloor['tables'][number]
export type FloorTableLiveState = {
 status: 'active' | 'reserved' | 'attention' | 'hold'
 timeLabel?: string
 customerLabel?: string
 warningTone?: 'danger' | 'caution'
}
export type FloorFaceRow = { kind: 'name' | 'capacity' | 'stopped' | 'time' | 'customer'; text: string }
export type FloorFace = { rows: FloorFaceRow[]; marks: 'below' | 'side' | null; stoppedIcon: boolean; rowHeight: number; width: number }

const FONT = 12, ROW = 16, MARK_ROW = 22, EDGE = 2
const LIVE_FONT = 14, LIVE_ROW = 18
/** 名前を省略しても何の卓か分かる最小の幅。 */
const MIN_NAME = 22

export function floorMarkCount(table: Table) {
 return Number(table.smokingPolicy !== undefined) + Number(table.shoesAllowed !== undefined)
}
export const floorMarksWidth = (count: number) => count === 2 ? 43 : count ? 20 : 0

/**
 * 画面の文字を12px未満にしないための、図の1に対する文字の倍率。
 * 図が等倍以上なら図と一緒に大きくなり、縮めた図では文字だけ画面の大きさを保つ。
 */
export const floorTextScale = (viewScale: number) => Math.max(1, 1 / viewScale)

function textWidth(text: string, font: number) {
 return [...text].reduce((sum, char) => sum + (/[\x20-\x7e\uff61-\uff9f]/.test(char) ? font * 0.65 : font), 0)
}

/** 卓の中央に水平に置いた、高さ height の箱の最大の幅。円卓と回した卓の角も越えない。 */
function roomWidth(table: Table, textScale: number, height: number, edge: number) {
 const w = table.width / textScale - edge * 2, h = table.height / textScale - edge * 2
 if (table.shape === 'circle') {
  const radius = Math.min(w, h) / 2
  return radius * 2 <= height ? 0 : 2 * Math.sqrt(radius ** 2 - (height / 2) ** 2)
 }
 const angle = table.rotation * Math.PI / 180, cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle))
 if (sin * height > w || cos * height > h) return 0
 return Math.min(cos > 1e-6 ? (w - sin * height) / cos : Infinity, sin > 1e-6 ? (h - cos * height) / sin : Infinity)
}

/** 名前だけを出す時の幅。円の丸みで名前が消えるより、角が少し重なる方を選ぶ。 */
const nameOnlyWidth = (table: Table, textScale: number, height: number) => Math.max(roomWidth(table, textScale, height, 1), Math.min(table.width, table.height) / textScale)

/** 卓の中に出す行を、切れずに入る範囲で多い順に選ぶ。停止中は省略せず、行が足りなければ印にする。 */
export function floorTableFace(table: Table, viewScale: number, name: string, capacity: string, stopped: boolean): FloorFace {
 const scale = floorTextScale(viewScale), marks = floorMarksWidth(floorMarkCount(table))
 const cap: FloorFaceRow = { kind: 'capacity', text: capacity }, stop: FloorFaceRow = { kind: 'stopped', text: '停止中' }
 const both: FloorFaceRow = { kind: 'capacity', text: `${capacity}・停止中` }
 // 停止中、人数、印の順に大事な物を残す。
 const groups = stopped ? [[[both], [cap, stop]], [[stop]]] : [[[cap]]]
 const label: FloorFaceRow = { kind: 'name', text: name }
 const places = marks ? (['below', 'side', null] as const) : [null]
 const candidates = groups.flatMap(bodies => places.flatMap(place => bodies.map(body => ({ body, place }))))
 for (const { body, place } of candidates) {
  const room = roomWidth(table, scale, (body.length + 1) * ROW + (place === 'below' ? MARK_ROW : 0), EDGE)
  const width = place === 'side' ? room - marks - 6 : room
  if (width < Math.max(MIN_NAME, ...body.map(row => textWidth(row.text, FONT))) || (place === 'below' && room < marks)) continue
  return { rows: [label, ...body], marks: place, stoppedIcon: false, rowHeight: ROW, width }
 }
 const width = nameOnlyWidth(table, scale, ROW)
 return { rows: [label], marks: null, stoppedIcon: stopped && width >= textWidth(name, FONT) + 15, rowHeight: ROW, width }
}

/** 予約がある卓の行。名前を必ず残し、時刻、お客さまの順に入るところまで出す。 */
export function floorLiveFace(table: Table, viewScale: number, name: string, time?: string, customer?: string): FloorFace {
 const scale = floorTextScale(viewScale)
 const all: FloorFaceRow[] = [{ kind: 'name', text: name }, ...(time ? [{ kind: 'time' as const, text: time }] : []), ...(customer ? [{ kind: 'customer' as const, text: customer }] : [])]
 for (let count = all.length; count > 1; count -= 1) {
  const rows = all.slice(0, count), width = roomWidth(table, scale, count * LIVE_ROW, 0)
  const needed = rows.map(row => row.kind === 'time' ? textWidth(row.text, LIVE_FONT) : MIN_NAME)
  if (width >= Math.max(...needed)) return { rows, marks: null, stoppedIcon: false, rowHeight: LIVE_ROW, width }
 }
 return { rows: all.slice(0, 1), marks: null, stoppedIcon: false, rowHeight: LIVE_ROW, width: nameOnlyWidth(table, scale, LIVE_ROW) }
}
