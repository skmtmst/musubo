import { Ban, Cigarette, CigaretteOff, Footprints, TriangleAlert } from 'lucide-react'
import type { RestaurantFloor } from '@line-crm/shared'
import type { FloorTableLiveState } from './restaurant-floor-map'
import { floorLiveFace, floorMarkCount, floorMarksWidth, floorTableFace, floorTextScale } from './restaurant-floor-details'
import styles from './restaurant-floor-map.module.css'

type Table = RestaurantFloor['tables'][number]

/** 既存の喫煙・土足の印。未設定の条件は推測せず、加熱式は禁煙と区別する。 */
function SeatMarks({ table }: { table: Table }) {
 const smoking = table.smokingPolicy
 const marks = [
  ...(smoking ? [{ key: 'smoking', label: smoking === 'heated_tobacco' ? '加熱式たばこのみ' : smoking === 'smoking' ? '喫煙' : '禁煙', prohibited: smoking === 'non_smoking', icon: smoking === 'non_smoking' ? CigaretteOff : Cigarette }] : []),
  ...(table.shoesAllowed !== undefined ? [{ key: 'shoes', label: table.shoesAllowed ? '土足可' : '土足不可', prohibited: !table.shoesAllowed, icon: Footprints }] : []),
 ]
 return <g className={styles.seatMarks}>{marks.map((mark, index) => <g key={mark.key} transform={`translate(${index * 23} 0)`} aria-label={mark.label}><title>{mark.label}</title><rect className={mark.prohibited ? styles.seatMarkBoxProhibited : styles.seatMarkBox} x={0.5} y={0.5} width={19} height={19} rx={2}/><mark.icon x={2.5} y={2.5} width={15} height={15}/>{mark.prohibited ? <line className={styles.seatMarkSlash} x1={1} y1={19} x2={19} y2={1}/> : null}</g>)}</g>
}

/** 閲覧用の卓の中身。図の倍率に関係なく文字を読める大きさに保ち、回した卓でも文字は水平に置く。 */
export default function RestaurantFloorFace({ table, name, capacity, stopped, state, viewScale }: { table: Table; name: string; capacity: string; stopped: boolean; state?: FloorTableLiveState; viewScale: number }) {
 const face = state ? floorLiveFace(table, viewScale, name, state.timeLabel, state.customerLabel) : floorTableFace(table, viewScale, name, capacity, stopped)
 const marksWidth = face.marks ? floorMarksWidth(floorMarkCount(table)) : 0
 const textHeight = face.rows.length * face.rowHeight
 const top = -(textHeight + (face.marks === 'below' ? 22 : 0)) / 2
 const left = -face.width / 2 - (face.marks === 'side' ? (marksWidth + 6) / 2 : 0)
 const warning = state ? state.warningTone ?? (state.status === 'attention' ? 'danger' : undefined) : undefined
 return <g data-floor-face={face.rows.map(row => row.kind).join(' ')} transform={`translate(${table.width / 2} ${table.height / 2}) rotate(${-table.rotation}) scale(${floorTextScale(viewScale)})`}>
  <foreignObject x={left} y={top} width={face.width} height={textHeight}>
   <div className={state ? styles.liveFace : styles.face}>{face.rows.map(row => <div key={row.kind} className={styles.faceRow} data-row={row.kind} data-tone={state?.status}>
    {row.kind === 'name' && face.stoppedIcon ? <Ban size={12} aria-label="停止中"/> : null}
    <span title={row.text}>{row.text}</span>
    {row.kind === 'name' && warning ? <TriangleAlert size={14} strokeWidth={2.3} className={warning === 'danger' ? styles.liveWarnDanger : styles.liveWarnCaution} aria-hidden="true"/> : null}
   </div>)}</div>
  </foreignObject>
  {face.marks ? <g transform={face.marks === 'below' ? `translate(${-marksWidth / 2} ${top + textHeight + 2})` : `translate(${left + face.width + 6} -10)`}><SeatMarks table={table}/></g> : null}
 </g>
}
