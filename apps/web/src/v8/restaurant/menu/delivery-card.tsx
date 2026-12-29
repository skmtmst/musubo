import { useEffect, useState } from 'react'
import Button from '@/components/shared/button'
import Card, { CardHeader } from '@/components/shared/card'
import { lineDeliveryApi, type LineDeliveryMenu } from '@/lib/api/helpers/line-delivery'
import styles from './edit.module.css'

/** 単品の分類。お酒を選んだ料理は、デリバリーに出せない。 */
export const MENU_CATEGORIES = ['メイン', '前菜・サラダ', 'ご飯・麺', 'デザート', '飲み物', 'お酒', 'その他']

/** この料理がデリバリーに出ているか。直すのは「デリバリー › メニューと値段」だけにして、2か所で食い違わないようにする。 */
export default function MenuDeliveryCard({ accountId, menuId, alcohol }: { accountId: string; menuId: string | null; alcohol: boolean }) {
  const [menu, setMenu] = useState<LineDeliveryMenu | null>(null)
  useEffect(() => {
    let active = true
    setMenu(null)
    if (menuId) void lineDeliveryApi.settings(accountId).then(({ data }) => { if (active) setMenu(data.menus.find((row) => row.id === menuId) ?? null) }).catch(() => undefined)
    return () => { active = false }
  }, [accountId, menuId])
  const text = alcohol ? 'お酒は、デリバリーに出せません。' : !menuId ? '保存して公開すると、デリバリーの「メニューと値段」に並びます。' : !menu ? '「メニューと値段」で、出すかと値段を決めます。' : menu.shown ? `出しています。LINE の値段は ${menu.linePrice.toLocaleString('ja-JP')}円です。${menu.soldOut ? 'きょうは売り切れです。' : ''}` : '出していません。'
  return <Card variant="form" gap="normal"><CardHeader size="stacked" title="デリバリー" /><p className={styles.note}>{text}</p>{menuId && !alcohol ? <div><Button size="compact" href="/restaurant-test/delivery?view=menu">デリバリーで決める</Button></div> : null}</Card>
}
