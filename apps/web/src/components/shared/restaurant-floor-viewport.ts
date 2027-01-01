import type {RestaurantFloor} from '@line-crm/shared'
import {floorContentBounds} from './restaurant-floor-map'

type Area={left:number;right:number;top:number;bottom:number}
type Frame={width:number;height:number}
/** 座席図の見ている所。fit は100%の縮尺の基準、range は動かせる範囲。 */
export type FloorFocus={fit:Area;range:Area;cx:number;cy:number}
/** 枠の大きさを測れるまで使う寸法。 */
export const DEFAULT_FLOOR_FRAME:Frame={width:604,height:604}
/** 卓が少なくても、604の枠に480より狭い範囲までは広げない。 */
const MAX_SCALE=604/480

/** 椅子・卓名と、下の縮尺操作の分も含めた図の範囲。保存座標は変更しない。 */
function floorArea(floor:RestaurantFloor):Area {
 const {left,right,top,bottom}=floorContentBounds(floor)
 return {left:left-50,right:right+50,top:top-50,bottom:bottom+100}
}
/** 図の全体を枠の真ん中に置く。 */
export function wholeFloorFocus(floor:RestaurantFloor):FloorFocus {
 const area=floorArea(floor)
 return {fit:area,range:area,cx:(area.left+area.right)/2,cy:(area.top+area.bottom)/2}
}
function shownSize({fit}:FloorFocus,zoom:number,frame:Frame):Frame {
 const scale=Math.min(frame.width/(fit.right-fit.left),frame.height/(fit.bottom-fit.top),MAX_SCALE)*zoom/100
 return {width:frame.width/scale,height:frame.height/scale}
}
/** 枠に収まる向きは真ん中、はみ出す向きは図の端まで。 */
function settle(center:number,size:number,start:number,end:number) {
 return size>=end-start?(start+end)/2:Math.max(start+size/2,Math.min(end-size/2,center))
}
/** 枠に見せる範囲。拡大・縮小・枠の大きさの変更は、今見ている所を中心にする。 */
export function floorFocusView(focus:FloorFocus,zoom:number,frame:Frame) {
 const {width,height}=shownSize(focus,zoom,frame),{range}=focus
 const cx=settle(focus.cx,width,range.left,range.right),cy=settle(focus.cy,height,range.top,range.bottom)
 return {x:cx-width/2,y:cy-height/2,width,height,cx,cy}
}
/** 卓を動かした後の範囲を読み直しながら、図を dx・dy だけ送る。 */
export function moveFloorFocus(focus:FloorFocus,zoom:number,frame:Frame,floor:RestaurantFloor,dx:number,dy:number):FloorFocus {
 const current=floorFocusView(focus,zoom,frame),range=floorArea(floor)
 const next=floorFocusView({fit:focus.fit,range,cx:current.cx-dx,cy:current.cy-dy},zoom,frame)
 return {fit:focus.fit,range,cx:next.cx,cy:next.cy}
}
