'use client'

import { useEffect, useRef } from 'react'
import { usePathname } from 'next/navigation'
import { useOptionalAccount } from '@/contexts/account-context'
import { registerStepUpHost } from '@/lib/api/transport/step-up-window'
import { useStepUpGate } from './step-up-prompt'

/** 自分の窓を持たない操作（CSV の書き出しや一括配信など）のための、共通の本人確認の窓。 */
export default function StepUpHost() {
  const { gate, prompt, cancel } = useStepUpGate()
  const latest = useRef(gate)
  latest.current = gate
  const pathname = usePathname()
  const accountId = useOptionalAccount()?.selectedAccountId
  useEffect(() => registerStepUpHost((purpose, action) => latest.current(purpose, action)), [])
  // 画面やアカウントが変わったら窓を閉じる。前の画面の操作を、次の画面で動かさない。
  useEffect(() => cancel, [pathname, accountId, cancel])
  // 同じ画面の中で対象だけが変わる「戻る」でも閉じる。
  useEffect(() => {
    window.addEventListener('popstate', cancel)
    return () => window.removeEventListener('popstate', cancel)
  }, [cancel])
  return prompt
}
