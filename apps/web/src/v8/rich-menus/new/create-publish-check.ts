'use client'

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { describeApiFailure, isForbiddenOrRateLimited } from '@/components/shared/api-error-message'
import { api } from '@/lib/api'
import { firstUnconfiguredArea } from './create-model'
import type { StepKey } from './create-options'
import type { Group, Page } from './create-types'

/** 公開・予約を止めた理由と、直す場所へ移るボタン。場所が分からない時は理由だけを出す。 */
export type PublishStop = { message: string; fix?: { label: string } & ({ step: StepKey; pageId: string; areaId: string | null } | { href: string }) }

type FailedCheck = { key: 'self' | 'line'; message: string; formId?: string }

/** 確かめで止まった理由に、直す場所を添える。 */
export function publishStopOf(check: FailedCheck, pages: Page[]): PublishStop {
  // 内容の不備だけ、サーバーが日本語の直し文にする。ほかはLINE側の障害や接続の切れで、内容は正しいかもしれない。
  const readable = /[ぁ-ん]/u.test(check.message)
  if (check.key === 'line' && !readable) {
    return { message: 'LINEに確かめられませんでした。しばらくおいてから、もう一度押してください。続く時は、LINEアカウントの接続を確かめてください。', fix: { label: 'LINEアカウントを開く', href: '/accounts' } }
  }
  if (check.formId) return { message: check.message, fix: { label: 'フォームを開く', href: `/form-submissions/edit?id=${encodeURIComponent(check.formId)}` } }
  if (check.key === 'self') {
    const noImage = pages.find((page) => !page.imageR2Key)
    if (noImage) return { message: pages.length > 1 ? `「${noImage.name}」の画像がありません。` : '画像がありません。', fix: { label: '画像を選ぶ', step: 'shape', pageId: noImage.id, areaId: null } }
    const unset = firstUnconfiguredArea(pages)
    if (unset) return { message: unset.reason, fix: { label: 'ボタンの動きを設定する', step: 'buttons', pageId: unset.pageId, areaId: unset.areaId } }
  }
  // 残りは面の位置・ボタンの名前・内容の不備。理由に名前があるタブと面、無ければ最初の面を開く。
  const page = pages.find((item) => check.message.includes(`「${item.name}」`)) ?? pages[0]
  const number = Number(/の?面(\d+)/u.exec(check.message)?.[1])
  const area = page?.areas.find((item) => item.label && check.message.includes(`の「${item.label}」`)) ?? page?.areas[number - 1] ?? page?.areas[0]
  return { message: readable ? check.message : '直す所があります。面の位置やボタンの内容を見直してください。', fix: page ? { label: 'ボタンの動きを見直す', step: 'buttons', pageId: page.id, areaId: area?.id ?? null } : undefined }
}

/** ［公開する］［予約する］を押した時の確かめ。書きかけを保存し、musuboとLINEの両方で確かめてから次へ進む。 */
export function usePublishCheck({ group, pages, dirty, checking, setChecking, saveDraft, proceed }: {
  group: Group | null
  pages: Page[]
  dirty: boolean
  /** 確かめている間。画面を離れる確認でも使うので、画面が持つ。 */
  checking: boolean
  setChecking: Dispatch<SetStateAction<boolean>>
  saveDraft: () => Promise<boolean>
  /** 確かめが通った後に行うこと。 */
  proceed: () => void
}) {
  const [stop, setStop] = useState<PublishStop | null>(null)
  const running = useRef(false)
  // 保存の後は版とタブの番号が変わる。確かめを待つ間に描き直された、新しい方を使う。
  const latest = useRef({ proceed, pages, groupId: group?.id })
  useEffect(() => { latest.current = { proceed, pages, groupId: group?.id } })
  useEffect(() => { setStop(null) }, [group?.id])

  async function checkThenProceed() {
    if (!group || running.current) return
    running.current = true
    setChecking(true)
    setStop(null)
    const stopWith = (next: PublishStop) => { if (latest.current.groupId === group.id) setStop(next) }
    try {
      if (dirty && !await saveDraft()) return
      const res = await api.richMenuGroups.validatePublish(group.id)
      if (!res.success) throw new Error(res.error)
      const ng = res.data.checks.find((check) => !check.ok)
      if (ng) { stopWith(publishStopOf(ng, latest.current.pages)); return }
      // 2つとも通った時だけ進む。片方しか返らない時は、確かめられていない。
      if (!res.data.checks.some((check) => check.key === 'line')) throw new Error('line check missing')
      if (latest.current.groupId === group.id) latest.current.proceed()
    } catch (failure) {
      stopWith({ message: isForbiddenOrRateLimited(failure) ? describeApiFailure(failure, '確認', { scope: 'store' }) : '公開できる形か確かめられませんでした。しばらくおいてから、もう一度押してください。' })
    } finally {
      running.current = false
      setChecking(false)
    }
  }

  return { checking, stop, clearStop: () => setStop(null), checkThenProceed }
}
