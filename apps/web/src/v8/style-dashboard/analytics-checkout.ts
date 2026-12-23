import type { RestaurantCheckoutAnalytics } from '@line-crm/shared'
import { formatNumber, formatYen } from '@/lib/format'
import type { StyleAnalytics } from './model'

export function checkoutAnalytics(data:RestaurantCheckoutAnalytics|undefined,tabs:StyleAnalytics['tabs']):StyleAnalytics {
 const c=data?.current,p=data?.previous
 const difference=c&&p&&c.enteredGroups&&p.enteredGroups&&p.total>0?(c.total-p.total)/p.total:null
 const points=(data?.daily??[]).map(day=>({label:day.date,now:day.total,prev:null}))
 const max=Math.max(1,...points.map(point=>point.now??0))
 const axis=[...new Set([0,Math.floor(points.length/2),points.length-1])].filter(i=>i>=0&&points[i]).map(i=>points[i].label.slice(5).replace('-','/'))
 return {tab:'checkout',tabs,cards:[
  {id:'checkout-total',title:'売上（お会計の合計）',valueText:c?.enteredGroups?formatYen(c.total):'—',help:'実際に退店した日の税込会計額の合計です。事前決済の入金とは別の数字です。',delta:difference===null?null:{text:`前の期間より ${difference>=0?'+':''}${(difference*100).toFixed(1)}%`,tone:difference>=0?'up':'down'}},
  {id:'checkout-average',title:'客単価',valueText:c?.average!=null?formatYen(c.average):'—',detail:c?`来店 ${formatNumber(c.groups)}組のうち ${formatNumber(c.enteredGroups)}組で計算`:'未取得',help:'金額を入力した退店の合計額÷組数です。人数あたりの金額ではありません。'},
  {id:'checkout-entered',title:'金額を入れた来店',valueText:c?formatNumber(c.enteredGroups):'—',unit:'組',detail:c?`入れていない来店 ${formatNumber(c.missingGroups)}組`:'未取得',help:'未入力は0円と区別し、客単価の計算から外します。'}
 ],chart:{title:'日ごとの売上',help:'店のタイムゾーンの実退店日で集計します。取消済みの退店は含みません。',points,max,ticks:[formatYen(max),formatYen(Math.round(max/2)),'0'],axis,...(points.some(point=>point.now!==null)?{}:{emptyMessage:'この期間に金額を入れた退店はありません。'})},table:null,side:[]}
}
