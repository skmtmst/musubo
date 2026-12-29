import { useState, type KeyboardEvent } from 'react'
import { ChevronRight, Plus, Trash2, UtensilsCrossed } from 'lucide-react'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import Dialog from '@/components/shared/dialog'
import { Field } from '@/components/shared/form-controls'
import IconButton from '@/components/shared/icon-button'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import NumberField from '@/components/shared/number-field'
import SegmentedControl from '@/components/shared/segmented'
import Select from '@/components/shared/select'
import StatusBadge, { type StatusBadgeTone } from '@/components/shared/status-badge'
import { TextField } from '@/components/shared/text-field'
import { lineNet, priceFloor, type LineDeliveryMenu, type LineDeliverySettings, type LineMenuOption } from '@/lib/api/helpers/line-delivery'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { isLow, lowMenus, raiseToFloor, yen } from './prices'
import rows from './rows.module.css'
import styles from './line.module.css'

type State = 'on' | 'today' | 'off'
const STATES: Array<{ value: State; label: string; tone: StatusBadgeTone }> = [{ value: 'on', label: '販売中', tone: 'success' }, { value: 'today', label: '本日売り切れ', tone: 'warning' }, { value: 'off', label: '出さない', tone: 'neutral' }]
const stateOf = (menu: LineDeliveryMenu): State => !menu.shown ? 'off' : menu.soldOut ? 'today' : 'on'
const MENU_HREF = '/restaurant-test/menu'
type Commit = (change: Partial<LineDeliverySettings>) => Promise<string>

/** デリバリー › メニューと値段。並ぶ料理はメニュー管理の単品。料理を押すと、1つの窓で全部変えられる。 */
export default function LineMenus({ settings, canManage, commit }: { settings: LineDeliverySettings; canManage: boolean; commit: Commit }) {
  const [editing, setEditing] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const low = lowMenus(settings)
  const chosen = settings.menus.find((menu) => menu.id === editing)
  if (settings.menus.length === 0) return <ListState kind="empty" title="単品のメニューがありません" description="メニュー管理で単品を作ると、ここに並びます。" action={<Button href={MENU_HREF}>メニュー管理を開く</Button>} />
  const raise = async () => { setBusy(true); setError(await commit({ menus: raiseToFloor(settings) })); setBusy(false) }
  return <>
    {low.length > 0 ? <Notice tone="warn" action={canManage ? <Button size="compact" busy={busy} onClick={() => void raise()}>最低の値段に合わせる</Button> : undefined}>{error || `値段が安すぎる料理が ${low.length}品 あります。`}</Notice> : null}
    <Card overflow="hidden">
      <ul className={rows.rows} aria-label="デリバリーに出すメニュー">{settings.menus.map((menu) => <MenuRow key={menu.id} menu={menu} low={isLow(menu, settings)} onOpen={canManage && !menu.alcohol ? () => setEditing(menu.id) : undefined} />)}</ul>
    </Card>
    <p className={styles.text}>料理の名前と写真は、<Button variant="text" size="inline" href={MENU_HREF}>メニュー管理</Button>で変えられます。</p>
    {chosen ? <MenuDialog key={chosen.id} menu={chosen} settings={settings} commit={commit} onClose={() => setEditing(null)} /> : null}
  </>
}

function MenuRow({ menu, low, onOpen }: { menu: LineDeliveryMenu; low: boolean; onOpen?: () => void }) {
  const state = STATES.find(({ value }) => value === stateOf(menu))!
  const onKey = (event: KeyboardEvent<HTMLLIElement>) => { if (onOpen && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onOpen() } }
  return <li className={rows.row} data-kind="menu" data-fixed={onOpen ? undefined : ''} role={onOpen ? 'button' : undefined} tabIndex={onOpen ? 0 : undefined} aria-label={onOpen ? `${menu.name}を変更する` : undefined} onClick={onOpen} onKeyDown={onKey}>
    {menu.photoUrl ? <img className={rows.photo} src={menu.photoUrl} alt="" width={56} height={56} loading="lazy" /> : <span className={rows.photo} aria-hidden="true"><UtensilsCrossed size={20} /></span>}
    <span className={rows.what}><strong>{menu.name}</strong><small>{menu.category ?? '未分類'}{menu.options.length > 0 ? `・追加できる物 ${menu.options.length}` : ''}</small></span>
    <span className={rows.state}>{menu.alcohol ? <small>お酒は出せません</small> : <StatusBadge tone={state.tone} size="delivery">{state.label}</StatusBadge>}</span>
    <span className={rows.price}>{menu.alcohol ? null : <>{yen(menu.linePrice)}{low ? <small data-low="">安すぎます</small> : null}</>}</span>
    {onOpen ? <ChevronRight className={rows.go} size={20} aria-hidden="true" /> : null}
  </li>
}

function MenuDialog({ menu, settings, commit, onClose }: { menu: LineDeliveryMenu; settings: LineDeliverySettings; commit: Commit; onClose: () => void }) {
  const [draft, setDraft] = useState(menu)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const put = (change: Partial<LineDeliveryMenu>) => setDraft((now) => ({ ...now, ...change }))
  const edit = (id: string, change: Partial<LineMenuOption>) => put({ options: draft.options.map((row) => row.id === id ? { ...row, ...change } : row) })
  const dirty = JSON.stringify(draft) !== JSON.stringify(menu)
  const { leaveTarget, confirmLeave, cancelLeave } = useUnsavedGuard({ dirty, busy })
  const floor = priceFloor(menu.price, settings)
  const low = isLow(draft, settings)
  const noName = draft.options.some((option) => !option.name.trim())
  const save = async () => {
    setBusy(true); setError('')
    const problem = await commit({ menus: settings.menus.map((row) => row.id === menu.id ? { ...draft, options: draft.options.map((option) => ({ ...option, name: option.name.trim() })) } : row) })
    setBusy(false)
    if (problem) setError(problem); else onClose()
  }
  return <><Dialog open title={menu.name} description={`店の値段 ${yen(menu.price)}`} designWidth={560} headerIcon={<UtensilsCrossed size={20} />} dirty={dirty} cancelLabel="閉じる" confirmLabel="保存する" busy={busy} confirmDisabled={low || noName} error={error || undefined} onCancel={onClose} onConfirm={() => void save()}>
    <div className={styles.stack}>
      <SegmentedControl aria-label="販売の状態" selectionMode="radio" value={stateOf(draft)} onChange={(value) => put({ shown: value !== 'off', soldOut: value === 'today' })} options={STATES.map(({ value, label }) => ({ value, label: value === 'today' ? '売り切れ' : label }))} />
      <div className={styles.priceRow}>
        <Field label="LINE の値段" optional={false} error={low ? `${yen(floor)}からにしてください` : undefined} note={low ? undefined : `${yen(floor)}から決められます`}><NumberField aria-label="LINE の値段" unit="円" value={String(draft.linePrice)} onChange={(event) => put({ linePrice: Number(event.target.value.replace(/[^0-9]/g, '')) })} /></Field>
        <p className={styles.text}>1品売れた時の純利益<strong data-low={low || undefined} className={styles.gainBig}>{yen(lineNet(draft.linePrice, settings))}</strong></p>
      </div>
      <section className={styles.group} aria-label="追加できる物">
        <strong>追加できる物</strong>
        {draft.options.length > 0 ? <div className={styles.options}>{draft.options.map((option) => <div key={option.id} className={styles.option}>
          <TextField aria-label="名前" placeholder="ごはん大盛り" maxLength={30} value={option.name} onChange={(event) => edit(option.id, { name: event.target.value })} />
          <NumberField aria-label={`${option.name || '追加'}の値段`} unit="円" value={String(option.price)} onChange={(event) => edit(option.id, { price: Number(event.target.value.replace(/[^0-9]/g, '')) })} />
          <Select aria-label={`${option.name || '追加'}の販売の状態`} size="full" value={option.soldOut ? 'today' : 'on'} onChange={(value) => edit(option.id, { soldOut: value === 'today' })} options={STATES.slice(0, 2).map(({ value, label }) => ({ value, label }))} />
          <IconButton aria-label={`${option.name || '追加'}を消す`} onClick={() => put({ options: draft.options.filter((row) => row.id !== option.id) })}><Trash2 size={16} aria-hidden="true" /></IconButton>
        </div>)}</div> : null}
        <div><Button size="compact" onClick={() => put({ options: [...draft.options, { id: crypto.randomUUID(), name: '', price: 0, soldOut: false }] })}><Plus size={16} aria-hidden="true" />追加する</Button></div>
      </section>
    </div>
  </Dialog><UnsavedLeaveDialog open={leaveTarget !== null} subject={menu.name} onConfirm={confirmLeave} onCancel={cancelLeave} /></>
}
