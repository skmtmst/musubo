'use client'

import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { Minus, Plus } from 'lucide-react'
import { floorBoxCorners, type RestaurantFloor } from '@line-crm/shared'
import RestaurantFloorMap from './restaurant-floor-map'
import IconButton from './icon-button'
import Button from './button'
import ListToolbar from './list-toolbar'
import styles from './restaurant-floor-viewer.module.css'
import { readableFloorDetails } from './restaurant-floor-details'
import { placeFixtureLabels } from './restaurant-floor-map'

export type FloorView = { scale: number | null; fit: boolean; full: boolean }
export const initialFloorView: FloorView = { scale: null, fit: false, full: false }
export const fitFullFloorView: FloorView = { scale: null, fit: true, full: true }
const MIN_READABLE_SCALE = 1 // 地図の文字12px、印15pxを初期表示で縮めない。

/** 保存座標を変えず、配置の余白と画面の表示倍率だけを計算する。 */
export function floorViewGeometry(floor: RestaurantFloor, width: number, height: number, view: FloorView) {
 const points = [...floor.tables.filter(t => t.visibleOnMap !== false), ...floor.fixtures].flatMap(floorBoxCorners)
 for(const placement of readableFloorDetails(floor).values()) {
  if(placement.kind==='external')points.push({x:placement.x,y:placement.y},{x:placement.x+placement.width,y:placement.y+placement.height})
 }
 const left=points.length?Math.min(...points.map(p=>p.x))-24:0
 const top=points.length?Math.min(...points.map(p=>p.y))-24:0
 const x=view.full?Math.min(0,left):left
 const y=view.full?Math.min(0,top):top
 const right = points.length ? Math.max(...points.map(p => p.x)) + 24 : floor.width
 const bottom = points.length ? Math.max(...points.map(p => p.y)) + 24 : floor.height
 const w = Math.max(1, (view.full ? Math.max(floor.width, right) : right) - x)
 const h = Math.max(1, (view.full ? Math.max(floor.height, bottom) : bottom) - y)
 const frameWidth = Math.max(1, width), frameHeight = Math.max(1, height)
 const scale = view.scale ?? (view.fit ? Math.min(frameWidth / w, frameHeight / h) : Math.max(MIN_READABLE_SCALE, frameWidth / w))
 return { scale, x, y, width: w, height: h }
}

type Props = Omit<ComponentProps<typeof RestaurantFloorMap>, 'viewport' | 'style' | 'penTableStyle' | 'onPan'> & {
 view?: FloorView
 onViewChange?: (view: FloorView) => void
 defaultFitFull?: boolean
 statusLegend?: boolean
}

/** 閲覧用の共通座席表。図面編集のドラッグ・保存とは別に表示だけを動かす。 */
export default function RestaurantFloorViewer({ view: controlled, onViewChange, defaultFitFull = false, statusLegend = false, ...props }: Props) {
 const defaultView = defaultFitFull ? fitFullFloorView : initialFloorView
 const [local, setLocal] = useState(defaultView)
 const view = controlled ?? local
 const update = (next: FloorView) => { setLocal(next); onViewChange?.(next) }
 const frame = useRef<HTMLDivElement>(null)
 const [size, setSize] = useState({ width: 600, height: 400 })
 const geometry = floorViewGeometry(props.floor, size.width, size.height, view)
 const live = useRef({ geometry, view }); live.current = { geometry, view }
 const pendingAnchor = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
 const drag = useRef<{ id: number; x: number; y: number; left: number; top: number; moved: boolean } | null>(null)
 const suppressClick = useRef(false)
 useLayoutEffect(() => {
  const element = frame.current
  if (!element) return
  const measure = () => {
   if (element.clientWidth > 0 && element.clientHeight > 0) setSize(old => old.width===element.clientWidth&&old.height===element.clientHeight?old:{ width: element.clientWidth, height: element.clientHeight })
  }
  measure()
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
  observer?.observe(element)
  return () => observer?.disconnect()
 }, [])
 const changeScale = (scale: number, left?: number, top?: number) => {
  const element = frame.current
  const { geometry: current, view: currentView } = live.current
  const next = Math.min(Math.max(4, current.scale), Math.max(0.1, scale))
  if(next===current.scale)return
  if (element) {
   const anchorLeft = left ?? element.clientWidth / 2, anchorTop = top ?? element.clientHeight / 2
   pendingAnchor.current = { x: (element.scrollLeft + anchorLeft) / current.scale, y: (element.scrollTop + anchorTop) / current.scale, left: anchorLeft, top: anchorTop }
  }
  update({ scale: next, fit: false, full: currentView.full })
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
   element.scrollLeft = anchor.x * geometry.scale - anchor.left
   element.scrollTop = anchor.y * geometry.scale - anchor.top
   pendingAnchor.current = null
  }
 }, [geometry.scale])
 useLayoutEffect(() => {
  // 階が変わったら画面外の古いスクロール位置を残さず、倍率は保つ。
  frame.current?.scrollTo?.({ left: 0, top: 0 })
 }, [props.floor.id, props.floor.storeId])
 const previousStore=useRef(props.floor.storeId)
 useLayoutEffect(()=>{
  if(previousStore.current!==props.floor.storeId){previousStore.current=props.floor.storeId;pendingAnchor.current=null;update(defaultView)}
 },[props.floor.storeId]) // eslint-disable-line react-hooks/exhaustive-deps
 const {legendItems}=placeFixtureLabels(props.floor,props.floor.fixtures,f=>({wall:'壁',entrance:'入口',kitchen:'厨房',toilet:'トイレ',window:'窓'}[f.kind]))
 return <div className={styles.viewer}>
  <div className={styles.tools} data-floor-tools="" onClick={e => e.stopPropagation()}>
   <ListToolbar singleRow filters={statusLegend ? <span className={styles.statusLegend} role="list" aria-label="卓の状態の見方">
    <span className={styles.statusLegendItem} role="listitem"><i className={styles.statusSwatch} data-swatch="active" aria-hidden="true"/>来店中</span>
    <span className={styles.statusLegendItem} role="listitem"><i className={styles.statusSwatch} data-swatch="reserved" aria-hidden="true"/>予約あり</span>
    <span className={styles.statusLegendItem} role="listitem"><i className={styles.statusSwatch} data-swatch="attention" aria-hidden="true"/>要対応</span>
    <span className={styles.statusLegendItem} role="listitem"><i className={styles.statusSwatch} data-swatch="empty" aria-hidden="true"/>空席</span>
   </span> : undefined} trailing={<>
    <IconButton aria-label="縮小" title="縮小" onClick={() => changeScale(geometry.scale / 1.2)} disabled={geometry.scale <= 0.1}><Minus size={16} aria-hidden="true"/></IconButton>
    <IconButton aria-label="拡大" title="拡大" onClick={() => changeScale(geometry.scale * 1.2)} disabled={geometry.scale >= 4}><Plus size={16} aria-hidden="true"/></IconButton>
    <Button onClick={() => { pendingAnchor.current = null; update({ scale: null, fit: true, full: true }); frame.current?.scrollTo?.({ left: 0, top: 0 }) }}>全体を表示</Button>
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
   <RestaurantFloorMap {...props} hideFixtureLegend readableDetails viewport={`${geometry.x} ${geometry.y} ${geometry.width} ${geometry.height}`} style={{ width: geometry.width * geometry.scale, height: geometry.height * geometry.scale }} />
  </div>
  {legendItems.length?<p className={styles.legend}>設備：{[...new Set(legendItems)].join('・')}</p>:null}
 </div>
}
