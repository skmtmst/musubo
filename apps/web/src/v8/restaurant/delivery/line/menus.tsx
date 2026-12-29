import { useState } from 'react'
import { Plus, Trash2, UtensilsCrossed } from 'lucide-react'
import Button from '@/components/shared/button'
import IconButton from '@/components/shared/icon-button'
import Card from '@/components/shared/card'
import { Field } from '@/components/shared/form-controls'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import NumberField from '@/components/shared/number-field'
import SectionHeader from '@/components/shared/section-header'
import Select from '@/components/shared/select'
import { TextField } from '@/components/shared/text-field'
import { keepTarget, lineNet, priceFloor, type LineDeliveryMenu, type LineDeliverySettings, type LineMenuOption } from '@/lib/api/helpers/line-delivery'
import { isLow, lowMenus, raiseToFloor, yen } from './prices'
import styles from './line.module.css'

const STATES = [{ value: 'on', label: '販売中' }, { value: 'today', label: '本日売り切れ' }, { value: 'off', label: '出さない' }]
const MENU_HREF = '/restaurant-test/menu'

/** デリバリー › メニューと値段。並ぶ料理はメニュー管理の単品。ここでは、販売の状態・LINE の値段・追加できる物を決める。 */
export default function LineMenus({ draft, put, lockedReason }: { draft: LineDeliverySettings; put: (change: Partial<LineDeliverySettings>) => void; lockedReason?: string }) {
  const low = lowMenus(draft)
  const set = (id: string, change: Partial<LineDeliveryMenu>) => put({ menus: draft.menus.map((row) => row.id === id ? { ...row, ...change } : row) })
  if (draft.menus.length === 0) return <ListState kind="empty" title="単品のメニューがありません" description="メニュー管理で単品を作ると、ここに並びます。" action={<Button href={MENU_HREF}>メニュー管理を開く</Button>} />
  return <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
    <SectionHeader title="出すメニュー" actions={<Button size="compact" href={MENU_HREF}>メニュー管理を開く</Button>} />
    <p className={styles.text}>メニュー管理の単品が並びます。名前・写真・説明・店の値段は、メニュー管理で直すとここにも入ります。</p>
    <p className={styles.split}><span>「最低」は、一番遠い所へ1品だけ届けても、純利益が目標（店の値段の {draft.keepPercent}%）に届く値段です。これより安くは出せません。</span></p>
    {low.length > 0 ? <Notice tone="warn" action={<Button size="compact" onClick={() => put({ menus: raiseToFloor(draft) })}>最低に合わせる</Button>}>最低より安い料理が {low.length}品 あります。</Notice> : null}
    <ul className={styles.rows}>{draft.menus.map((menu) => <DishRow key={menu.id} menu={menu} draft={draft} lockedReason={lockedReason} onChange={(change) => set(menu.id, change)} />)}</ul>
  </Card>
}

function DishRow({ menu, draft, lockedReason, onChange }: { menu: LineDeliveryMenu; draft: LineDeliverySettings; lockedReason?: string; onChange: (change: Partial<LineDeliveryMenu>) => void }) {
  const [open, setOpen] = useState(false)
  const floor = priceFloor(menu.price, draft)
  const bad = isLow(menu, draft)
  const options = (change: (rows: LineMenuOption[]) => LineMenuOption[]) => onChange({ options: change(menu.options) })
  const edit = (id: string, change: Partial<LineMenuOption>) => options((rows) => rows.map((row) => row.id === id ? { ...row, ...change } : row))
  return <li className={styles.dishItem}>
    <div className={styles.dish}>
      {menu.photoUrl ? <img className={styles.photo} src={menu.photoUrl} alt="" width={48} height={48} loading="lazy" /> : <span className={styles.photo} aria-hidden="true"><UtensilsCrossed size={20} /></span>}
      <span className={`${styles.words} ${styles.title}`}>{menu.name}<small>{menu.alcohol ? 'お酒は出せません' : <>{menu.category ?? '分類なし'}・<span className={styles.keep}>店の値段 {yen(menu.price)}</span></>}</small>{menu.alcohol ? null : <span className={styles.more}><Button size="inline" variant="text" textTone="accent" aria-expanded={open} aria-label={`${menu.name}に追加できる物`} onClick={() => setOpen(!open)}>追加できる物{menu.options.length > 0 ? `（${menu.options.length}）` : ''}</Button></span>}</span>
      {menu.alcohol ? null : <>
        <span className={styles.net}>純利益 <strong data-low={bad || undefined}>{yen(lineNet(menu.linePrice, draft))}</strong><small>目標 {yen(keepTarget(menu.price, draft))}</small></span>
        <span className={styles.price}><Field label="LINE の値段" labelHidden optional={false} error={bad ? `最低 ${yen(floor)}` : undefined} note={bad ? undefined : `最低 ${yen(floor)}`}><NumberField aria-label={`${menu.name}の LINE の値段`} unit="円" value={String(menu.linePrice)} onChange={(event) => onChange({ linePrice: Number(event.target.value.replace(/[^0-9]/g, '')) })} /></Field></span>
        <span className={styles.state}><Select aria-label={`${menu.name}の販売の状態`} size="full" lockedReason={lockedReason} value={!menu.shown ? 'off' : menu.soldOut ? 'today' : 'on'} onChange={(value) => onChange({ shown: value !== 'off', soldOut: value === 'today' })} options={STATES} /></span>
      </>}
    </div>
    {open ? <div className={styles.options}>
      {menu.options.length === 0 ? <p className={styles.text}>「ごはん大盛り」「目玉焼き」など、料理に足せる物を作れます。</p> : null}
      {menu.options.map((option) => <div key={option.id} className={styles.option}>
        <TextField aria-label="名前" placeholder="ごはん大盛り" maxLength={30} value={option.name} onChange={(event) => edit(option.id, { name: event.target.value })} />
        <NumberField aria-label={`${option.name || '追加'}の値段`} unit="円" value={String(option.price)} onChange={(event) => edit(option.id, { price: Number(event.target.value.replace(/[^0-9]/g, '')) })} />
        <Select aria-label={`${option.name || '追加'}の販売の状態`} size="full" value={option.soldOut ? 'today' : 'on'} onChange={(value) => edit(option.id, { soldOut: value === 'today' })} options={STATES.slice(0, 2)} />
        <IconButton aria-label={`${option.name || '追加'}を消す`} onClick={() => options((rows) => rows.filter((row) => row.id !== option.id))}><Trash2 size={16} aria-hidden="true" /></IconButton>
      </div>)}
      <div><Button size="compact" onClick={() => options((rows) => [...rows, { id: crypto.randomUUID(), name: '', price: 0, soldOut: false }])}><Plus size={16} aria-hidden="true" />追加する</Button></div>
    </div> : null}
  </li>
}
