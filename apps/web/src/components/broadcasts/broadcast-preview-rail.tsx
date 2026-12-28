'use client'

import { LinePreviewButtons } from '@/components/shared/line-preview'
import type { InsertTokenNames } from '@/components/shared/insert-tokens'
import { useInsertTokenNames } from '@/lib/use-insert-token-names'

import type { AccountWithStats } from '@/contexts/account-context'
import { BubblePreview } from './broadcast-preview-model'


import { type BroadcastStepKey } from '@/components/broadcasts/broadcast-steps'
import Button from '@/components/shared/button'
import LinePreview from '@/components/shared/line-preview'
import SegmentedControl from '@/components/shared/segmented'
import { type BroadcastBubble,type BroadcastMessageButton } from '@/lib/api'
import { useBroadcastAb } from '@/v8/broadcast-ab/public/use-ab/index'
import { Send } from 'lucide-react'
import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react'
import PreviewLauncher from '@/components/templates/preview-launcher'
import { bubblesError } from './broadcast-form-model'
import styles from './broadcast-form-v8.module.css'

type BroadcastPreviewRailContext = {
  ab: ReturnType<typeof useBroadcastAb>
  bubbles: BroadcastBubble[]
  currentStep: BroadcastStepKey | null
  messageButtons: BroadcastMessageButton[]
  openTestDialog: () => Promise<void>
  previewCloseRef: RefObject<HTMLButtonElement | null>
  reviewKey: string
  previewOpen: boolean
  previewToggleRef: RefObject<HTMLButtonElement | null>
  senderName?: string
  senderIconUrl?: string
  saving: boolean
  scheduledLabel: string | null
  selectedAccount: AccountWithStats | null
  sendWhenLabel: string | null
  setPreviewOpen: Dispatch<SetStateAction<boolean>>
  testBlockReason: string
  tokenNames?: InsertTokenNames
}

export function BroadcastPreviewRail({ ab, bubbles, currentStep, messageButtons, openTestDialog, previewCloseRef, reviewKey, previewOpen, previewToggleRef, saving, scheduledLabel, senderName, senderIconUrl, selectedAccount, sendWhenLabel, setPreviewOpen, testBlockReason, tokenNames }: BroadcastPreviewRailContext) {
  const loadedTokenNames = useInsertTokenNames(tokenNames ? null : (selectedAccount?.id ?? null))
  const effectiveTokenNames = tokenNames ?? loadedTokenNames
  const previousKey = useRef(reviewKey)
  useEffect(() => {
    if (previousKey.current !== reviewKey) { previousKey.current = reviewKey; setPreviewOpen(false) }
  }, [reviewKey, setPreviewOpen])
  const previewBubbles = ab.tab === 'B' && ab.b ? ab.b : bubbles
  const emptyMessage = previewBubbles.every((bubble) => bubble.type === 'text' && !String(bubble.content.text ?? '').trim())
  const deliveryCaption = scheduledLabel ? `${scheduledLabel} に届きます` : currentStep === 'schedule' || currentStep === 'confirm' ? sendWhenLabel ?? '左で配信日時を設定してください' : '配信日時は手順 4 で設定します'
  const closeButton = <Button ref={previewCloseRef} className={styles.previewClose} size="compact" onClick={() => { setPreviewOpen(false); previewToggleRef.current?.focus() }}>閉じる</Button>
  const messagePreview = (compact: boolean) => <div className={styles.phonePreview}>
          <LinePreview compact={compact} accountName={selectedAccount?.name} note="実際のLINE表示に近い確認用プレビューです。" caption={deliveryCaption} empty={emptyMessage ? '左でメッセージを入れると、ここに出ます' : false}>
            <div className="flex flex-col gap-3 text-ink">{previewBubbles.map((bubble) => <BubblePreview key={bubble.id} bubble={bubble} senderIconUrl={senderIconUrl} accountName={senderName??selectedAccount?.name} composer={currentStep === 'message'} time={scheduledLabel?.match(/\b\d{2}:\d{2}\b/)?.[0]} tokenNames={effectiveTokenNames} />)}<LinePreviewButtons buttons={messageButtons} time={scheduledLabel?.match(/\b\d{2}:\d{2}\b/)?.[0]} tokenNames={effectiveTokenNames} /></div>
          </LinePreview>
        </div>
  // 本文がまだ無い手順 1〜2 では、欄を出さない。
  if (currentStep === 'basic' || currentStep === 'audience') return null
  return (<aside id="broadcast-line-preview" className={styles.preview} data-open={previewOpen || currentStep === 'confirm' || undefined} aria-label="LINEの見え方">
        <div className={styles.previewHead}><h3>LINE の見え方</h3>{currentStep === 'confirm' ? null : closeButton}</div>
        {ab.hasB ? <SegmentedControl aria-label="見本の案" size="compact" value={ab.tab} options={[{ value: 'A', label: 'A 案の見本' }, { value: 'B', label: 'B 案の見本' }]} onChange={ab.setTab} /> : null}
        {messagePreview(true)}
        <div className={styles.previewActions}><Button type="button" disabled={Boolean(testBlockReason) || saving} title={testBlockReason || (saving ? '保存が終わるまでお待ちください' : undefined)} onClick={() => void openTestDialog()}><Send size={16} aria-hidden /> テストを送る</Button><PreviewLauncher key={reviewKey} label="大きく見る">{messagePreview(false)}{ab.hasB ? <SegmentedControl aria-label="見本の案" size="compact" value={ab.tab} options={[{ value: 'A', label: 'A 案の見本' }, { value: 'B', label: 'B 案の見本' }]} onChange={ab.setTab} /> : null}</PreviewLauncher></div>
        {bubblesError(bubbles) ? <p className="text-xs text-ink-faint">本文を入れるとテストを送れます</p> : null}
      </aside>)
}
