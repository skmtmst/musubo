'use client'

import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { Minus, Plus } from 'lucide-react'
import type { RestaurantFloor } from '@line-crm/shared'
import RestaurantFloorMap, { floorContentBounds, viewerFixtureLabels } from './restaurant-floor-map'
import IconButton from './icon-button'
import Button from './button'
import ListToolbar from './list-toolbar'
import styles from './restaurant-floor-viewer.module.css'

/** null は「全体表示」。卓と設備がちょうど収まる倍率で見せる。 */
export type FloorView = { scale: number | null }
export const initialFloorView: FloorView = { scale: null }
/** 座席・卓管理の最初の表示（604pxの枠に480以上の範囲）より大きくは広げない。 */
const MAX_INITIAL_SCALE = 604 / 480
/** 椅子・連結の線・選んだ印の分の余白。 */
const MARGIN = 40

/** 保存座標を変えず、画面に出す範囲と倍率だけを計算する。図が枠より小さい時は中央に置く。 */
export function floorViewGeometry(floor: RestaurantFloor, width: number, height: number, view: FloorView) {
 const bounds = floorContentBounds(floor)
 const contentWidth = bounds.right - bounds.left + MARGIN * 2, contentHeight = bounds.bottom - bounds.top + MARGIN * 2
 const frameWidth = Math.max(1, width), frameHeight = Math.max(1, height)
 const scale = view.scale ?? Math.min(frameWidth / contentWidth, frameHeight / contentHeight, MAX_INITIAL_SCALE)
 const shownWidth = Math.max(contentWidth, frameWidth / scale), shownHeight = Math.max(contentHeight, frameHeight / scale)
 return { scale, x: (bounds.left + bounds.right - shownWidth) / 2, y: (bounds.top + bounds.bottom - shownHeight) / 2, width: shownWidth, height: shownHeight }
}

type Props = Omit<ComponentProps<typeof RestaurantFloorMap>, 'viewport' | 'viewScale' | 'style' | 'penTableStyle' | 'onPan'> & {
 view?: FloorView
 onViewChange?: (view: FloorView) => void
 statusLegend?: boolean
 /** 道具の行の左に置く物（階の切り替えなど）。 */
 lead?: ReactNode
}

/** 閲覧用の共通座席表。図面編集のドラッグ・保存とは別に表示だけを動かす。 */
export default function RestaurantFloorViewer({ view: controlled, onViewChange, statusLegend = false, lead, ...props }: Props) {
 const [local, setLocal] = useState(initialFloorView)
 const view = controlled ?? local
 const update = (next: FloorView) => { setLocal(next); onViewChange?.(next) }
 const frame = useRef<HTMLDivElement>(null)
 const [size, setSize] = useState({ width: 600, height: 400 })
 const geometry = floorViewGeometry(props.floor, size.width, size.height, view)
 const live = useRef({ geometry, size }); live.current = { geometry, size }
 const pendingAnchor = useRef<{ x: number; y: number; left?: number; top?: number } | null>(null)
 const drag = useRef<{ id: number; x: number; y: number; left: number; top: number; moved: boolean } | null>(null)
 const suppressClick = useRef(false)
 useLayoutEffect(() => {
  const element = frame.current
  if (!element) return
  const measure = () => {
   const width = element.clientWidth, height = element.clientHeight
   const { geometry: current, size: old } = live.current
   if (width <= 0 || height <= 0 || (old.width === width && old.height === height)) return
   // 枠の大きさが変わっても、今見ている所を真ん中に残す。
   pendingAnchor.current ??= { x: current.x + (element.scrollLeft + old.width / 2) / current.scale, y: current.y + (element.scrollTop + old.height / 2) / current.scale }
   setSize({ width, height })
  }
  measure()
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
  observer?.observe(element)
  return () => observer?.disconnect()
 }, [])
 const changeScale = (scale: number, left?: number, top?: number) => {
  const element = frame.current
  const { geometry: current } = live.current
  const next = Math.min(Math.max(4, current.scale), Math.max(0.1, scale))
  if(next===current.scale)return
  if (element) {
   const anchorLeft = left ?? element.clientWidth / 2, anchorTop = top ?? element.clientHeight / 2
   pendingAnchor.current = { x: current.x + (element.scrollLeft + anchorLeft) / current.scale, y: current.y + (element.scrollTop + anchorTop) / current.scale, left: anchorLeft, top: anchorTop }
  }
  update({ scale: next })
 }
 // Ctrl+wheel はトラックパッドのピンチも含む。ブラウザ全体のズームを抑える。
 const wheelAction = useRef(changeScale); wheelAction.current = changeScale
 useEffect(() => {
  const element = frame.current
  if (!element) return
  const wheel = (event: WheelEvent) => {
   if (!event.ctrlKey && !event.metaKey) return
   event.preventDefault()
   const rect = element.getBoundingClientRect()
   wheelAction.current(live.current.geometry.scale * Math.exp(-event.deltaY * 0.005), event.clientX - rect.left, event.clientY - rect.top)
  }
  element.addEventListener('wheel', wheel, { passive: false })
  return () => element.removeEventListener('wheel', wheel)
 }, [])
 useLayoutEffect(() => {
  const anchor = pendingAnchor.current, element = frame.current
  if (anchor && element) {
   element.scrollLeft = (anchor.x - geometry.x) * geometry.scale - (anchor.left ?? element.clientWidth / 2)
   element.scrollTop = (anchor.y - geometry.y) * geometry.scale - (anchor.top ?? element.clientHeight / 2)
   pendingAnchor.current = null
  }
 }, [geometry.scale, geometry.x, geometry.y, size])
 const showMiddle = (next: typeof geometry) => {
  const element = frame.current
  if (!element) return
  const width = element.clientWidth || size.width, height = element.clientHeight || size.height
  element.scrollLeft = (next.width * next.scale - width) / 2
  element.scrollTop = (next.height * next.scale - height) / 2
  // 倍率や枠の大きさがこの後で変わる時は、描き直した後に真ん中へ合わせる。
  const changing = next.scale !== live.current.geometry.scale || width !== size.width || height !== size.height
  pendingAnchor.current = changing ? { x: next.x + next.width / 2, y: next.y + next.height / 2 } : null
 }
 useLayoutEffect(() => {
  // 階が変わったら前の階で見ていた位置を残さず、倍率は保って図の真ん中を見せる。
  showMiddle(live.current.geometry)
 }, [props.floor.id, props.floor.storeId]) // eslint-disable-line react-hooks/exhaustive-deps
 const previousStore=useRef(props.floor.storeId)
 useLayoutEffect(()=>{
  if(previousStore.current!==props.floor.storeId){previousStore.current=props.floor.storeId;pendingAnchor.current=null;update(initialFloorView)}
 },[props.floor.storeId]) // eslint-disable-line react-hooks/exhaustive-deps
 const { legendItems } = viewerFixtureLabels(props.floor, geometry.scale)
 return <div className={styles.viewer}>
  <div className={styles.tools} data-floor-tools="" onClick={e => e.stopPropagation()}>
   <ListToolbar singleRow filters={statusLegend ? <span className={styles.statusLegend} role="list" aria-label="卓の状態の見方">
    <span className={styles.statusLegendItem} role="listitem"><i className={styles.statusSwatch} data-swatch="active" aria-hidden="true"/>来店中</span>
    <span className={styles.statusLegendItem} role="listitem"><i className={styles.statusSwatch} data-swatch="reserved" aria-hidden="true"/>予約あり</span>
    <span className={styles.statusLegendItem} role="listitem"><i className={styles.statusSwatch} data-swatch="attention" aria-hidden="true"/>要対応</span>
    <span className={styles.statusLegendItem} role="listitem"><i className={styles.statusSwatch} data-swatch="empty" aria-hidden="true"/>空席</span>
   </span> : lead} trailing={<>
    <IconButton aria-label="縮小" title="縮小" onClick={() => changeScale(geometry.scale / 1.2)} disabled={geometry.scale <= 0.1}><Minus size={16} aria-hidden="true"/></IconButton>
    <IconButton aria-label="拡大" title="拡大" onClick={() => changeScale(geometry.scale * 1.2)} disabled={geometry.scale >= 4}><Plus size={16} aria-hidden="true"/></IconButton>
    <Button onClick={() => { showMiddle(floorViewGeometry(props.floor, size.width, size.height, initialFloorView)); update(initialFloorView) }}>全体表示</Button>
   </>}/>
  </div>
  <div ref={frame} className={styles.viewport} role="region" aria-label="座席表の表示範囲" tabIndex={0} data-floor-scale={geometry.scale} data-fit-screen={props.fitScreen||undefined}
   onPointerDownCapture={e => {
    suppressClick.current = false
    if (e.button !== 0 || e.pointerType==='touch') return
    const rect=e.currentTarget.getBoundingClientRect()
    if(e.currentTarget.clientWidth>0&&(e.clientX-rect.left>=e.currentTarget.clientWidth||e.clientY-rect.top>=e.currentTarget.clientHeight))return
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, left: e.currentTarget.scrollLeft, top: e.currentTarget.scrollTop, moved: false }
   }}
   onPointerMove={e => {
    if((e.buttons&1)===0){drag.current=null;return}
    const start = drag.current
    if (!start || e.pointerId !== start.id) return
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5 && !start.moved) return
    start.moved = true; suppressClick.current = true
    e.currentTarget.setPointerCapture?.(e.pointerId)
    e.currentTarget.scrollLeft = start.left - (e.clientX - start.x)
    e.currentTarget.scrollTop = start.top - (e.clientY - start.y)
   }}
   onClick={e=>{if(e.target===e.currentTarget)props.onClearSelection?.()}}
   onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null; suppressClick.current = false }}
   onClickCapture={e => { if (suppressClick.current) { e.preventDefault(); e.stopPropagation(); suppressClick.current = false } }}>
   <RestaurantFloorMap {...props} hideFixtureLegend viewScale={geometry.scale} viewport={`${geometry.x} ${geometry.y} ${geometry.width} ${geometry.height}`} style={{ width: geometry.width * geometry.scale, height: geometry.height * geometry.scale }} />
  </div>
  {legendItems.length?<p className={styles.legend}>設備：{[...new Set(legendItems)].join('・')}</p>:null}
 </div>
}
