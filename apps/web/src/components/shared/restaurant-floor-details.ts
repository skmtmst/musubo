import { floorBoxCorners, floorBoxesOverlap, type RestaurantFloor } from '@line-crm/shared'

type Table = RestaurantFloor['tables'][number]
export type FloorDetailsPlacement = { x: number; y: number; width: number; height: number; kind: 'stacked' | 'inline' | 'external' }
export function floorMarkCount(table: Table) {
 return Number(table.smokingPolicy !== undefined) + Number(table.shoesAllowed !== undefined)
}
function bounds(table: Table) {
 const points=floorBoxCorners(table)
 const x=Math.min(...points.map(p=>p.x)),y=Math.min(...points.map(p=>p.y))
 return {x,y,width:Math.max(...points.map(p=>p.x))-x,height:Math.max(...points.map(p=>p.y))-y}
}
/** 極小卓の文字・印を隣卓へ重ねない。回転卓でも注記は画面に正対させる。 */
export function readableFloorDetails(floor: RestaurantFloor): Map<string, FloorDetailsPlacement> {
 const tables=floor.tables.filter(t=>t.visibleOnMap!==false)
 const occupied=tables.map(bounds).concat(floor.fixtures.map(f=>({...f})))
 const annotations: FloorDetailsPlacement[]=[]
 const placements=new Map<string,FloorDetailsPlacement>()
 for(const table of tables) {
  const upright=table.rotation%360===0
  const circle=table.shape==='circle'
  if(upright && table.width>=60 && table.height>=60 && (!circle||Math.min(table.width,table.height)>=88)) {
   placements.set(table.id,{...table,kind:'stacked'}); continue
  }
  if(upright && !circle && table.width>=96 && table.height>=32) {
   placements.set(table.id,{...table,kind:'inline'}); continue
  }
  const box=bounds(table),width=120,height=floorMarkCount(table)?40:18,gap=12
  const cx=box.x+box.width/2,cy=box.y+box.height/2
  const candidates=[
   {x:box.x+box.width+gap,y:cy-height/2},
   {x:cx-width/2,y:box.y+box.height+gap},
   {x:cx-width/2,y:box.y-height-gap},
   {x:box.x-width-gap,y:cy-height/2},
  ]
  const collides=(candidate:{x:number;y:number})=>[...occupied,...annotations].some(other=>floorBoxesOverlap({...candidate,width,height,rotation:0},{...other,rotation:0}))
  let selected=candidates.find(candidate=>!collides(candidate))
  // 密集した配置でも情報を捨てず、図の右側の空いている行へ出す。
  if(!selected) {
   const x=Math.max(floor.width,...occupied.map(b=>b.x+b.width))+gap
   let y=box.y
   while(collides({x,y}))y+=height+gap
   selected={x,y}
  }
  const placement={...selected,width,height,kind:'external' as const}
  annotations.push(placement);placements.set(table.id,placement)
 }
 return placements
}
