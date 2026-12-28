'use client'
import Notice from '@/components/shared/notice'

import type { FolderSelectCreate } from '@/components/shared/folder-select'


import { type BroadcastStepKey } from '@/components/broadcasts/broadcast-steps'
import Button from '@/components/shared/button'
import Disclosure from '@/components/shared/disclosure'
import { BroadcastStepLead } from './broadcast-step-lead'
import FolderSelect,{ folderById } from '@/components/shared/folder-select'
import { OptionalBadge, RequiredBadge } from '@/components/shared/form-controls'
import HelpTip from '@/components/shared/help-tip'
import RadioCard,{ RadioCardGroup } from '@/components/shared/radio-card'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import { type ApiBroadcast } from '@/lib/api'
import { formatDateTime,formatNumber } from '@/lib/format'
import { Send } from 'lucide-react'
import Link from 'next/link'
import type { Dispatch,SetStateAction } from 'react'
import { TITLE_MAX } from './broadcast-form-model'
import styles from './broadcast-form-v8.module.css'
import { TextField as SharedTextField, TextArea as SharedTextArea } from '@/components/shared/text-field'

type BroadcastBasicStepContext = {
  canCreateFolder: boolean
  createFolder: FolderSelectCreate
  deliveryMethod: "new" | "template" | "duplicate"
  duplicateRecent: (broadcast: ApiBroadcast) => void
  folderId: string
  folders: { id: string; name: string; color?: string | null; }[]
  goToStep: (step: BroadcastStepKey) => void | undefined
  internalMemo: string
  recentBroadcasts: ApiBroadcast[]
  recentState: 'unselected' | 'loading' | 'error' | 'ready'
  retryRecent: () => void
  setComposerTemplateIndex: Dispatch<SetStateAction<number | null>>
  setComposerTemplateKind: Dispatch<SetStateAction<string | undefined>>
  setDeliveryMethod: Dispatch<SetStateAction<"new" | "template" | "duplicate">>
  setFolderId: Dispatch<SetStateAction<string>>
  setInternalMemo: Dispatch<SetStateAction<string>>
  setShowTemplatePicker: Dispatch<SetStateAction<boolean>>
  setTitle: Dispatch<SetStateAction<string>>
  shows: (step: BroadcastStepKey) => boolean
  title: string
}

export function BroadcastBasicStep({ canCreateFolder, createFolder, deliveryMethod, duplicateRecent, folderId, folders, goToStep, internalMemo, recentBroadcasts, recentState, retryRecent, setComposerTemplateIndex, setComposerTemplateKind, setDeliveryMethod, setFolderId, setInternalMemo, setShowTemplatePicker, setTitle, shows, title }: BroadcastBasicStepContext) {
  return (<section id="broadcast-step-basic" className={shows('basic') ? styles.section : 'hidden'}>
          <BroadcastStepLead title="どうやって作りますか？" note="お客さまに届くのは、最後の「送る」を押した後です。途中でやめても大丈夫です。" />
              <SaveErrorField names={["broadcast-delivery-method","value","deliveryMethod"]}><RadioCardGroup legend="配信方法" className={styles.methodCards}>
                {([
                  ['new', '新しく作る', '文字や写真を一から入れます'],
                  ['template', 'テンプレートから作る', '保存した文を選んで直します'],
                  ['duplicate', '前の配信をもとに作る', '前に作った配信を写して直します'],
                ] as const).map(([value, label, description]) => (
                  <RadioCard
                    key={value}
                    name="broadcast-delivery-method"
                    value={value}
                    checked={deliveryMethod === value}
                    title={label}
                    note={description}
                    onChange={(next) => {
                      setDeliveryMethod(next as typeof deliveryMethod)
                      if (next === 'template') {
                        setComposerTemplateIndex(null); setComposerTemplateKind(undefined)
                        setShowTemplatePicker(true)
                        goToStep('message')
                      }
                    }}
                    /* 選択済みの「テンプレートを選択」をもう一度押すと、
                       一覧を開き直せる（radio の change は発火しないため）。 */
                    onClick={value === 'template' && deliveryMethod === 'template'
                      ? () => { setComposerTemplateIndex(null); setComposerTemplateKind(undefined); setShowTemplatePicker(true); goToStep('message') }
                      : undefined}
                  />
                ))}
              </RadioCardGroup></SaveErrorField>
          {deliveryMethod === 'duplicate' ? <div>
          <div className={styles.recentHeader}><h4>どの配信をもとにしますか？</h4><Link href="/broadcasts">ほかの配信を見る →</Link></div>
          <div className={styles.recentList}>
            {recentState === 'unselected' ? <p className="text-xs text-ink-faint">LINEアカウントを選ぶと最近の配信を表示します。</p>
              : recentState === 'loading' ? <p role="status" className="text-xs text-ink-faint">最近の配信を読み込んでいます…</p>
              : recentState === 'error' ? <Notice tone="danger" action={<Button onClick={retryRecent}>もう一度読み込む</Button>}>最近の配信を読み込めませんでした。</Notice>
              : recentBroadcasts.length ? recentBroadcasts.map((broadcast) => (
              <div key={broadcast.id} className={styles.recentRow}>
                <Send size={16} aria-hidden /><span className={styles.recentName} title={broadcast.title}>{broadcast.title}</span>
                <span className="text-ink-faint">{broadcast.sentAt || broadcast.scheduledAt ? formatDateTime(broadcast.sentAt ?? broadcast.scheduledAt ?? '') : '下書き'}・{broadcast.totalCount == null ? '—' : `${formatNumber(broadcast.totalCount)}人`}</span>
                <Button size="compact" aria-label={`「${broadcast.title}」をもとに作る`} onClick={() => duplicateRecent(broadcast)}>選ぶ</Button>
              </div>
            )) : <p className="text-xs text-ink-faint">最近の配信はまだありません。</p>}
          </div>
          </div> : null}
          <label className={styles.nameField}>
            <span className={styles.labelRow}><span className="text-ink text-sm font-bold">配信名<RequiredBadge /></span><span className="text-xs text-ink-faint">{title.trim().length} / {TITLE_MAX}文字</span></span>
            <SaveErrorField names={["title"]}><SharedTextField maxLength={TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例：8月キャンペーンのお知らせ" controlHeight="tall" bordered padding="md" /></SaveErrorField>
            <small>自分たちが一覧で見分けるための名前です。お客さまには見えません</small>
          </label>
          <Disclosure size="compact" title="くわしい設定" hint="フォルダ・社内メモ"><div className={styles.basicFields}>
            <label><span className={styles.labelRow}>フォルダ</span><SaveErrorField names={["folderId","folder_id"]}><FolderSelect aria-label="フォルダ" value={folderId} onChange={setFolderId} folders={folders.map(folderById)} onCreate={canCreateFolder ? createFolder : undefined} size="full" /></SaveErrorField></label>
            <label><span className={styles.labelRow}><span className="inline-flex items-center gap-1.5">社内メモ <OptionalBadge /></span><HelpTip label="社内メモの説明">友だちには表示されません</HelpTip></span><SaveErrorField names={["internalMemo","internal_memo"]}><SharedTextArea aria-label="社内メモ" value={internalMemo} onChange={(event) => setInternalMemo(event.target.value)} rows={1} size="expandable" placeholder="配信の目的や運用メモ" /></SaveErrorField></label>
          </div></Disclosure>
        </section>)
}
