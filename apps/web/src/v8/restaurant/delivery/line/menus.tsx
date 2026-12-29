import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import { Field } from '@/components/shared/form-controls'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import NumberField from '@/components/shared/number-field'
import SectionHeader from '@/components/shared/section-header'
import Toggle from '@/components/shared/toggle'
import { keepTarget, lineNet, priceFloor, type LineDeliveryMenu, type LineDeliverySettings } from '@/lib/api/helpers/line-delivery'
import { isLow, lowMenus, raiseToFloor, yen } from './prices'
import styles from './line.module.css'

const MENU_HREF = '/restaurant-test/menu'

/** デリバリー › メニューと値段。並ぶ料理はメニュー管理の単品。ここでは、出すか・LINE の値段・売り切れだけを決める。 */
export default function LineMenus({ draft, put, lockedReason }: { draft: LineDeliverySettings; put: (change: Partial<LineDeliverySettings>) => void; lockedReason?: string }) {
  const low = lowMenus(draft)
  const set = (id: string, change: Partial<LineDeliveryMenu>) => put({ menus: draft.menus.map((row) => row.id === id ? { ...row, ...change } : row) })
  if (draft.menus.length === 0) return <ListState kind="empty" title="単品のメニューがありません" description="メニュー管理で単品を作ると、ここに並びます。" action={<Button href={MENU_HREF}>メニュー管理を開く</Button>} />
  return <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
    <SectionHeader title="出すメニュー" actions={<Button size="compact" href={MENU_HREF}>メニュー管理を開く</Button>} />
    <p className={styles.text}>メニュー管理の単品が並びます。名前・写真・説明・店の値段は、メニュー管理で直すとここにも入ります。</p>
    <p className={styles.split}><span>「最低」は、一番遠い所へ1品だけ届けても、残したい額（店の値段の {draft.keepPercent}%）が手元に残る値段です。これより安くは出せません。</span></p>
    {low.length > 0 ? <Notice tone="warn" action={<Button size="compact" onClick={() => put({ menus: raiseToFloor(draft) })}>最低に合わせる</Button>}>最低より安い料理が {low.length}品 あります。</Notice> : null}
    <ul className={styles.rows}>{draft.menus.map((menu) => {
      const floor = priceFloor(menu.price, draft)
      const bad = isLow(menu, draft)
      return <li key={menu.id} className={styles.dish}>
        <span className={styles.words}>{menu.name}<small>{menu.alcohol ? 'お酒は出せません' : <>{menu.category ?? '分類なし'}・<span className={styles.keep}>店の値段 {yen(menu.price)}</span></>}</small></span>
        {menu.alcohol ? null : <>
          <span className={styles.net}>手元に残る額 <strong data-low={bad || undefined}>{yen(lineNet(menu.linePrice, draft))}</strong><small>残したい額 {yen(keepTarget(menu.price, draft))}</small></span>
          <span className={styles.price}><Field label="LINE の値段" labelHidden optional={false} error={bad ? `最低 ${yen(floor)}` : undefined} note={bad ? undefined : `最低 ${yen(floor)}`}><NumberField aria-label={`${menu.name}の LINE の値段`} unit="円" value={String(menu.linePrice)} onChange={(event) => set(menu.id, { linePrice: Number(event.target.value.replace(/[^0-9]/g, '')) })} /></Field></span>
          <span className={styles.stock}>{menu.shown ? <Button size="compact" aria-pressed={menu.soldOut} onClick={() => set(menu.id, { soldOut: !menu.soldOut })}>{menu.soldOut ? '販売に戻す' : '売り切れにする'}</Button> : null}{menu.shown && menu.soldOut ? <small>きょうは売り切れ</small> : null}</span>
        </>}
        <span className={styles.toggle}><Toggle label={`${menu.name}をデリバリーに出す`} checked={menu.shown && !menu.alcohol} disabled={menu.alcohol} disabledReason={menu.alcohol ? 'お酒は出せません' : undefined} lockedReason={lockedReason} onChange={(shown) => set(menu.id, { shown })} /></span>
      </li>
    })}</ul>
  </Card>
}
