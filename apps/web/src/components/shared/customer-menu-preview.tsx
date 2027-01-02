'use client'

import { useMemo } from 'react'
import { MENU_PREVIEW_CONFIG, MENU_PREVIEW_VIEW, readMenuPreviewConfig, type CustomerLook, type MenuPreviewItem, type MenuPreviewView } from '@line-crm/shared'
import CustomerPreviewFrame from './customer-preview-frame'
import LiffPhoneFrame from './liff-phone-frame'
import Notice from './notice'
import { Tabs } from './tabs'
import styles from './customer-booking-preview.module.css'

/** お客さまの「メニュー」の見本。本物のお客さまの画面の部品に、編集中の1品だけを渡して出す。 */
export default function CustomerMenuPreview({ look, storeName, item, view, onViewChange }: {
  look: CustomerLook
  storeName: string
  item: MenuPreviewItem
  view: MenuPreviewView
  onViewChange: (view: MenuPreviewView) => void
}) {
  const payload = useMemo(() => readMenuPreviewConfig({
    type: MENU_PREVIEW_CONFIG, storeName: storeName.slice(0, 200), view, item,
    look: { preset: look.preset, primaryColor: look.primaryColor, backgroundColor: look.backgroundColor, headingFont: look.headingFont },
  }), [look, storeName, view, item])
  const openable = Boolean(item.description?.trim()) || item.photos.length > 0
  return <div className={styles.root}>
    <Tabs size="compact" label="見本の画面" items={[
      { label: '一覧での見え方', current: view === 'list', onClick: () => onViewChange('list') },
      { label: '押した時の詳細', current: view === 'detail', onClick: () => onViewChange('detail') },
    ]} />
    {openable ? null : <p className={styles.note}>説明か写真を入れると、押して詳細を見られます。</p>}
    {payload
      ? <LiffPhoneFrame showHeader={false} label="お客さまのメニューの見本">
          <CustomerPreviewFrame payload={payload} title="お客さまのメニューの見本" onMessage={(data) => {
            const message = data as { type?: unknown; view?: unknown } | null
            if (message?.type === MENU_PREVIEW_VIEW && (message.view === 'list' || message.view === 'detail')) onViewChange(message.view)
          }} />
        </LiffPhoneFrame>
      : <Notice tone="warn" message="見本の内容を確認できませんでした。入力を確かめてください。" />}
  </div>
}
