// @vitest-environment happy-dom
import {afterEach,describe,expect,it,vi} from 'vitest'
import {cleanup,createEvent,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {normalizeAllergen, type ReservationBoardEntry} from '@line-crm/shared'
import ReservationBoard, { ReservationDining } from './reservation-board'
import RestaurantFloorMap from './restaurant-floor-map'
import { BookingVisibleLegend } from './booking-presentation'
import { bookingStateLabels } from './booking-state'
const entry:ReservationBoardEntry={id:'r',kind:'seats',version:4,scopeId:'s',startsAt:'2027-02-01T09:00:00Z',endsAt:'2027-02-01T11:00:00Z',status:'confirmed',customerName:'予約のお客さま',guestCount:2,resourceIds:['t1'],resourceLabel:'T1',source:'phone',courseName:null,note:null,dining:null,holdExpiresAt:null}
const resources=[{id:'t1',label:'T1',capacity:2,active:true},{id:'t2',label:'T2',capacity:2,active:true}]
afterEach(()=>{cleanup();vi.restoreAllMocks()})
describe('共通盤の操作',()=>{
 it('人の予約の軸は受け持ちを「担当」と呼び、スタッフとは書かない',()=>{
  const person={...entry,kind:'people' as const,resourceIds:['p1'],resourceLabel:'佐々木'}
  for(const singleRowToolbar of [false,true]){
   const view=render(<ReservationBoard kind="people" axis="resource" singleRowToolbar={singleRowToolbar} entries={[person]} resources={[{id:'p1',label:'佐々木',capacity:1,active:true}]} onOpen={()=>{}} onAxis={()=>{}} dates={['2027-02-01']}/>)
   const axis=view.container.querySelector('[aria-label="予約の軸"]')!
   expect(axis.textContent).toContain('時間×担当')
   expect(axis.textContent).not.toContain('スタッフ')
   view.unmount()
  }
 })
 it('表示軸を切り替えても詳細欄の入力を保つ',()=>{
  const renderBody=(body:React.ReactNode)=><section>{body}<input aria-label="詳細メモ" /></section>
  const props={entries:[entry],resources,onOpen:()=>{},onAxis:()=>{},renderBody,dates:['2027-02-01']}
  const view=render(<ReservationBoard {...props} axis="list" />)
  const input=screen.getByLabelText('詳細メモ') as HTMLInputElement
  fireEvent.change(input,{target:{value:'編集中'}})
  view.rerender(<ReservationBoard {...props} axis="resource" />)
  view.rerender(<ReservationBoard {...props} axis="list" />)
  expect(screen.getByLabelText('詳細メモ')).toBe(input)
  expect(input.value).toBe('編集中')
 })
 it('一覧に指定した日時形式を使い、年の異なる予約を区別する',()=>{
  const older={...entry,id:'older',startsAt:'2026-02-01T09:00:00Z'}
  render(<ReservationBoard axis="list" columns="dining" entries={[older,entry]} resources={resources} onOpen={()=>{}} formatListDateTime={value=>value.slice(0,10).replaceAll('-','/')}/>)
  expect(screen.getByText('2026/02/01')).toBeTruthy()
  expect(screen.getByText('2027/02/01')).toBeTruthy()
 })
 it('飲食の一覧で名前から同じ予約を開き、注意事項は全文を読めて印刷にも残る',async()=>{
  const open=vi.fn(),allergy='そば・小麦・えび（予約時に確認した内容）',normalized=normalizeAllergen(allergy)
  vi.spyOn(HTMLElement.prototype,'scrollWidth','get').mockReturnValue(300)
  vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(80)
  render(<ReservationBoard axis="list" columns="dining" diningContentColumns entries={[{...entry,currentAllergy:allergy}]} resources={resources} onOpen={open}/>)
  fireEvent.click(screen.getByRole('button',{name:entry.customerName}))
  expect(open).toHaveBeenCalledWith(entry.id)
  // 見出しと出どころの2か所で、どちらも省いた全文を持つ。
  const note=screen.getAllByTitle(normalized)[0]
  await waitFor(()=>expect(note.getAttribute('aria-label')).toBe(normalized))
  fireEvent.focus(note)
  expect((await screen.findByRole('tooltip')).textContent).toBe(normalized)
  vi.spyOn(window,'requestAnimationFrame').mockImplementation(cb=>setTimeout(()=>cb(0),0) as unknown as number)
  const print=vi.spyOn(window,'print').mockImplementation(()=>{expect(document.querySelector('[data-reservation-print]')?.textContent).toContain(normalized)})
  fireEvent.click(screen.getByRole('button',{name:'印刷'}))
  await waitFor(()=>expect(print).toHaveBeenCalledTimes(1))
 })
 it('移動には読んだ版を送り、失敗しても元の予約を残す',async()=>{
  const move=vi.fn().mockRejectedValue(new Error('409'))
  const {container}=render(<ReservationBoard entries={[entry]} resources={resources} dates={['2027-02-01']} canWrite onOpen={()=>{}} onMove={move}/>)
  const booking=screen.getByRole('button',{name:/予約のお客さま 2名 18:00/});fireEvent.dragStart(booking)
  const track=container.querySelector('[data-resource-id="t2"]')!;vi.spyOn(track,'getBoundingClientRect').mockReturnValue({left:0,width:600} as DOMRect)
  const drop=createEvent.drop(track);Object.defineProperty(drop,'clientX',{value:100});fireEvent(track,drop);await waitFor(()=>expect(move).toHaveBeenCalledTimes(1))
  expect(move.mock.calls[0][1]).toMatchObject({kind:'seats',expectedVersion:4,tableId:'t2'})
  expect(await screen.findByText(/予約は元のまま/)).toBeTruthy();expect(screen.getByRole('button',{name:/予約のお客さま 2名 18:00/})).toBeTruthy()
 })
 it('閲覧者には変更操作を出さず、予約を読む操作を残す',()=>{
  const action=vi.fn(()=> <button>取消</button>)
  render(<ReservationBoard axis="list" entries={[entry]} resources={resources} canWrite={false} actions={action} onOpen={()=>{}}/>)
  expect(screen.queryByRole('button',{name:'取消'})).toBeNull();expect(action).not.toHaveBeenCalled();expect(screen.getByRole('button',{name:'予約のお客さま'})).toBeTruthy()
 })
 it('印刷の全ページ取得に失敗したら、途中のページを印刷しない',async()=>{
  const print=vi.spyOn(window,'print').mockImplementation(()=>{}),load=vi.fn().mockRejectedValue(new Error('network'))
  render(<ReservationBoard entries={[entry]} resources={resources} onOpen={()=>{}} loadPrintEntries={load}/>)
  fireEvent.click(screen.getByRole('button',{name:'印刷'}));expect(await screen.findByText(/印刷する予約を読み込めません/)).toBeTruthy();expect(print).not.toHaveBeenCalled()
 })
 it('印刷は読み直した全件を使い、変更のボタンを出さない',async()=>{
  let printed=''
  const print=vi.spyOn(window,'print').mockImplementation(()=>{const sheet=document.querySelector('[data-reservation-print]');printed=sheet?.textContent??document.querySelector('h2')?.parentElement?.textContent??'';expect(sheet?.parentElement).toBe(document.body);expect(sheet?.textContent).toContain('然 渋谷店');expect(sheet?.querySelector('[data-write-operation]')).toBeNull()})
  vi.spyOn(window,'requestAnimationFrame').mockImplementation(cb=>setTimeout(()=>cb(0),0) as unknown as number)
  const second={...entry,id:'r2',customerName:'次のページのお客さま'}
  render(<ReservationBoard printContext="然 渋谷店 ／ 有効な予約" axis="list" entries={[entry]} resources={resources} canWrite actions={()=> <button>予約を取り消す</button>} onOpen={()=>{}} loadPrintEntries={async()=>[entry,second]}/>)
  fireEvent.click(screen.getByRole('button',{name:'印刷'}));await waitFor(()=>expect(print).toHaveBeenCalledTimes(1))
  expect(printed).toContain('次のページのお客さま');expect(printed).not.toContain('予約を取り消す')
 })
 it('直接来店は電話と区別し、保存元のmanualは変えない',()=>{
  render(<ReservationBoard axis="list" entries={[{...entry,source:'manual',note:'ウォークイン（予約なしの来店）'}]} resources={resources} onOpen={()=>{}}/>);expect(screen.getByText('ウォークイン')).toBeTruthy();expect(screen.queryByText('電話')).toBeNull()
 })
 it('月の切り替えでは対象月の日数を守る',()=>{
  render(<ReservationBoard axis="month" entries={[entry]} resources={resources} onOpen={()=>{}} dates={['2027-02-01']}/>)
  expect(screen.getByText('28日')).toBeTruthy();expect(screen.queryByText('31日')).toBeNull()
 })
})

it('飲食の項目の任意指定は右欄だけに作用し、既定の内容は保つ', () => {
 const row={...entry,currentAllergy:'小麦',friendAllergy:'["えび"]',dining:{allergy:'えび',anniversary:'誕生日',seatPreference:'窓側',courseAllergens:['乳'],capturedAt:'2027-02-01T00:00:00Z'}}
 const view=render(<ReservationDining dense entry={row}/>)
 const original=view.container.innerHTML
 const originalText=view.container.textContent
 expect(view.container.querySelector('[data-detail-fields]')).toBeNull()
 view.rerender(<ReservationDining dense presentation={undefined} entry={row}/>)
 expect(view.container.innerHTML).toBe(original)
 view.rerender(<ReservationDining dense presentation="detail" entry={row}/>)
 expect(view.container.querySelector('[data-detail-fields]')).toBeTruthy()
 for(const text of ['小麦・えび','予約で答えた','友だち情報','誕生日','窓側','乳']) expect(view.container.textContent).toContain(text)
 expect(originalText).toContain('小麦・えび')
 expect(screen.getByRole('region',{name:'飲食'})).toBeTruthy()
})

describe('操作が1行の台帳の［印の見方］',()=>{
 const helpPlacement=(entries:ReservationBoardEntry[],notice?:React.ReactNode)=>{
  const {container}=render(<ReservationBoard singleRowToolbar entries={entries} resources={resources} dates={['2027-02-01']} onOpen={()=>{}} notice={notice}/>)
  const helps=screen.getAllByRole('button',{name:'予約の印の見方'})
  const row=container.querySelector('[data-control-row]')!
  return {helps,inRow:helps.every(help=>row.contains(help))}
 }
 it('予約が0件でも、印の見方は操作の行の中だけに出て、印の見方だけの行を作らない',()=>{
  const {helps,inRow}=helpPlacement([])
  expect(helps).toHaveLength(1)
  expect(inRow).toBe(true)
 })
 it('予約があるときも印の見方は操作の行に1つだけ出し、状態の並びは下に残す',()=>{
  const {helps,inRow}=helpPlacement([entry])
  expect(helps).toHaveLength(1)
  expect(inRow).toBe(true)
  /* 確定だけの日は、見分ける相手が無いので印を並べない。 */
  expect(screen.queryByRole('list',{name:'予約の状態'})).toBeNull()
 })
 it('確定以外の状態がある日は、その日にある印を並べる',()=>{
  helpPlacement([entry,{...entry,id:'r2',status:'cancelled'}])
  expect(screen.getByRole('list',{name:'予約の状態'}).textContent).toContain('確定')
 })
 it('「？」を押すと、文字の［印の見方］と同じ状態の説明がすべて出る',async()=>{
  const itemsOf=async(trigger:HTMLElement)=>{
   fireEvent.click(trigger)
   const list=await screen.findByRole('list',{name:'予約の印の見方'})
   const items=Array.from(list.querySelectorAll('[role="listitem"]')).map(item=>item.textContent)
   fireEvent.keyDown(document,{key:'Escape'})
   cleanup()
   return items
  }
  render(<BookingVisibleLegend states={[]}/>)
  const classic=await itemsOf(screen.getByRole('button',{name:'予約の印の見方'}))
  render(<ReservationBoard singleRowToolbar entries={[]} resources={resources} dates={['2027-02-01']} onOpen={()=>{}}/>)
  const compact=await itemsOf(screen.getByRole('button',{name:'予約の印の見方'}))
  expect(classic).toEqual(Object.values(bookingStateLabels))
  expect(compact).toEqual(classic)
 })
 it('知らせがあるときも、印の見方は知らせの行に重ねず操作の行に置く',()=>{
  const {helps,inRow}=helpPlacement([],<p>停止中の卓があります</p>)
  expect(helps).toHaveLength(1)
  expect(inRow).toBe(true)
 })
 it('座席表で小さい卓を選ぶと、タッチでも分かる選択中の卓と人数を表示する',()=>{
  const smallFloor={id:'f1',storeId:'s1',name:'1階',width:660,height:420,version:1,outline:[],fixtures:[],tables:[{id:'c1',x:500,y:140,width:36,height:36,rotation:0,shape:'circle' as const}]}
  render(<ReservationBoard axis="floor" floor={smallFloor} entries={[]} resources={[{id:'c1',label:'C1',capacity:1,active:true}]} dates={['2027-02-01']} onOpen={()=>{}}/>)
  fireEvent.click(screen.getByRole('button',{name:'C1・1人卓'}))
  expect(screen.getByRole('status').textContent).toBe('選択中の卓：C1・1人卓')
 })
 it('共通の拡大縮小表示でも既存の予約を開く動作・卓の選択・階切替を保つ',()=>{
  const floor={id:'f1',storeId:'s1',name:'1階',width:660,height:420,version:1,outline:[],fixtures:[],tables:[{id:'t1',x:60,y:80,width:110,height:76,rotation:0,shape:'rectangle' as const}]}
  const onOpen=vi.fn()
  const {container,rerender}=render(<ReservationBoard axis="floor" floor={floor} entries={[entry]} resources={resources} dates={['2027-02-01']} onOpen={onOpen}/>)
  const svgDefault=container.querySelector('svg[aria-label="1階の座席表"]')!
  expect(screen.getByRole('region',{name:'座席表の表示範囲'}).contains(svgDefault)).toBe(true)
  fireEvent.click(screen.getByRole('button',{name:'T1・2人卓'}))
  expect(onOpen).toHaveBeenCalledWith('r')
  expect(screen.getByRole('button',{name:'T1・2人卓'}).getAttribute('data-selected')).toBeNull()
  expect(screen.getByRole('status').textContent).toBe('選択中の卓：T1・2人卓')

  const onSelectFloorTable=vi.fn()
  rerender(<ReservationBoard axis="floor" floor={floor} entries={[entry]} resources={resources} dates={['2027-02-01']} onOpen={onOpen} selectedFloorTableId="t1" onSelectFloorTable={onSelectFloorTable}/>)
  const svgWrapped=container.querySelector('svg[aria-label="1階の座席表"]')!
  expect(screen.getByRole('region',{name:'座席表の表示範囲'}).contains(svgWrapped)).toBe(true)
  expect(screen.getByRole('button',{name:'T1・2人卓'}).getAttribute('data-selected')).toBe('true')

  const floor2={...floor,id:'f2',name:'2階'}
  rerender(<ReservationBoard axis="floor" floor={floor} floors={[floor,floor2]} entries={[entry]} resources={resources} dates={['2027-02-01']} onOpen={onOpen}/>)
  expect(screen.getByRole('group',{name:'階・エリア'})).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'T1・2人卓'}))
  expect(onOpen).toHaveBeenCalledWith('r')
 })
 it('座席表の縮小表示は明示的に指定した呼び出し元だけに付き、ほかの呼び出し元や編集モードには付かない',()=>{
  const floor={id:'f1',storeId:'s1',name:'1階',width:660,height:420,version:1,outline:[],fixtures:[],tables:[{id:'t1',x:60,y:80,width:110,height:76,rotation:0,shape:'rectangle' as const}]}
  const direct=render(<RestaurantFloorMap floor={floor} labels={resources} onSelect={()=>{}} onClearSelection={()=>{}}/>)
  expect(direct.container.querySelector('svg[aria-label="1階の座席表"]')!.getAttribute('data-fit-screen')).toBeNull()
  direct.rerender(<RestaurantFloorMap floor={floor} labels={resources} onSelect={()=>{}} fitScreen penTableStyle/>)
  expect(direct.container.querySelector('svg[aria-label="1階の座席表"]')!.getAttribute('data-fit-screen')).toBeNull()
  direct.rerender(<RestaurantFloorMap floor={floor} labels={resources} onSelect={()=>{}} fitScreen/>)
  expect(direct.container.querySelector('svg[aria-label="1階の座席表"]')!.getAttribute('data-fit-screen')).toBe('true')
  cleanup()

  const board=render(<ReservationBoard axis="floor" floor={floor} entries={[]} resources={resources} dates={['2027-02-01']} onOpen={()=>{}} onSelectFloorTable={()=>{}}/>)
  expect(board.container.querySelector('svg[aria-label="1階の座席表"]')!.getAttribute('data-fit-screen')).toBeNull()
  board.rerender(<ReservationBoard axis="floor" floor={floor} entries={[]} resources={resources} dates={['2027-02-01']} onOpen={()=>{}} onSelectFloorTable={()=>{}} fitFloorScreen/>)
  expect(board.container.querySelector('svg[aria-label="1階の座席表"]')!.getAttribute('data-fit-screen')).toBe('true')
 })
})

it('同じ画面で時間の盤に切り替えて戻っても座席表の倍率を保つ',()=>{
 const floor={id:'f1',storeId:'s1',name:'1階',width:1600,height:1200,version:1,outline:[],fixtures:[],tables:[{id:'t1',x:60,y:80,width:110,height:76,rotation:0,shape:'rectangle' as const}]}
 const props={floor,entries:[entry],resources,dates:['2027-02-01'],onOpen:vi.fn()}
 const view=render(<ReservationBoard {...props} axis="floor"/>)
 fireEvent.click(screen.getByRole('button',{name:'縮小'}))
 const scale=screen.getByRole('region',{name:'座席表の表示範囲'}).getAttribute('data-floor-scale')
 view.rerender(<ReservationBoard {...props} axis="resource"/>)
 expect(screen.queryByRole('region',{name:'座席表の表示範囲'})).toBeNull()
 view.rerender(<ReservationBoard {...props} axis="floor"/>)
 expect(screen.getByRole('region',{name:'座席表の表示範囲'}).getAttribute('data-floor-scale')).toBe(scale)
})

it('詳細と一覧の確認済みなしを食材の青い注意にせず、結果表示はなしで出す',()=>{
 const none={...entry,currentAllergy:'なし'};
 const view=render(<ReservationDining dense entry={none}/>);expect(screen.getByText('なし')).toBeTruthy();expect(view.container.querySelector('[data-size="dining"][data-tone="info"]')).toBeNull();view.unmount();
 const list=render(<ReservationBoard axis="list" columns="dining" entries={[none]} resources={resources} onOpen={()=>{}}/>);expect(screen.getByText('なし')).toBeTruthy();expect(list.container.querySelector('[data-size="dining"][data-tone="info"]')).toBeNull();
});
