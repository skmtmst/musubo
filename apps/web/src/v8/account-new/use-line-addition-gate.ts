'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { api } from '@/lib/api'
import { ApiError } from '@/lib/api/transport/errors'
import { readLineAdditionBlock } from '@/lib/musubo-line-addition-block'
import type { MusuboLineAdditionState } from '@/lib/api/features/musubo-line-addition'

/*
 * 新しい登録の入口で、追加料金の確認が先に要るかを確かめる。
 * 2個目以降は、入力の前に追加料金の画面へ送る。
 * 判定はサーバーの見積もりAPIの返事だけで行い、状況を読めないときは今までどおり登録を開く
 * （接続の確認でサーバーが同じ決まりを確かめ直す）。
 * 1個目の人を待たせないため、返事を待つ間も登録の画面は開いておき、追加料金が要ると分かったときだけ移る。
 */
export const LINE_ADDITION_PATH = '/hq/billing/line-addition'

export type LineAdditionGate = 'open' | 'redirecting'

type AdditionAnswer = { success: true; data: MusuboLineAdditionState } | { success: false; error?: string }

/** 見積もりが返り、確認済みで未使用の追加枠が無いときだけ、追加料金の確認が先に要る。 */
export function needsLineAdditionConfirmation(answer: AdditionAnswer | null | undefined): boolean {
  if (!answer || !answer.success || !answer.data) return false
  return answer.data.pending?.canConnect !== true
}

export function useLineAdditionGate(enabled: boolean): LineAdditionGate {
  const router = useRouter()
  const [gate, setGate] = useState<LineAdditionGate>('open')
  useEffect(() => {
    if (!enabled) return
    let active = true
    void Promise.resolve().then(() => api.musuboLineAddition.get()).then((answer) => {
      if (!active) return
      if (!needsLineAdditionConfirmation(answer as AdditionAnswer)) return
      setGate('redirecting')
      router.replace(LINE_ADDITION_PATH)
    }).catch(async caught => {
      if (!(caught instanceof ApiError) || caught.status !== 409) return
      const reason = await readLineAdditionBlock()
      if (!active || !reason) return
      setGate('redirecting')
      router.replace(LINE_ADDITION_PATH)
    })
    return () => { active = false }
  }, [enabled, router])
  return gate
}
