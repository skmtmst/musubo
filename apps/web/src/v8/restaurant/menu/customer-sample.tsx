'use client'

import { useMemo, useState } from 'react'
import { DEFAULT_CUSTOMER_LOOK, type MenuPreviewItem, type MenuPreviewView, type RestaurantCoursePhoto } from '@line-crm/shared'
import CustomerMenuPreview from '@/components/shared/customer-menu-preview'
import { useCustomerLook } from '@/components/shared/use-customer-look'
import { usePreviewPhotos } from './use-preview-photos'
import styles from './edit.module.css'

export type CustomerSampleValue = Omit<MenuPreviewItem, 'photos'>

/** 編集中の内容が、お客さまのスマホでどう見えるか。右の欄と、畳んだ時の窓の両方で使う。 */
export default function CustomerSample({ accountId, storeName, value, photos }: {
  accountId: string | null; storeName: string; value: CustomerSampleValue; photos: readonly RestaurantCoursePhoto[]
}) {
  const [view, setView] = useState<MenuPreviewView>('list')
  const { look, error } = useCustomerLook(accountId)
  const shown = usePreviewPhotos(accountId, photos)
  const signature = JSON.stringify([value, shown.photos.map(photo => [photo.id, photo.x, photo.y])])
  const item = useMemo<MenuPreviewItem>(() => ({ ...value, photos: shown.photos }), [signature]) // eslint-disable-line react-hooks/exhaustive-deps
  return <div className={styles.side}>
    <CustomerMenuPreview look={look ?? DEFAULT_CUSTOMER_LOOK} storeName={storeName} item={item} view={view} onViewChange={setView} />
    {shown.failed ? <p className={styles.note}>{`写真${shown.failed}枚を見本に出せませんでした。`}</p> : null}
    {error ? <p className={styles.note}>店のデザインを読み込めなかったので、基本の色で出しています。</p> : null}
  </div>
}
