'use client'

import type { BroadcastStepKey } from '@/components/broadcasts/broadcast-steps'


import { useSaveFormErrors } from '@/components/shared/save-form-errors'
import { commonVarTestFailureMessage } from '@/lib/api/helpers/common-var-test-failure'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import { api,ApiError,type ApiBroadcast } from '@/lib/api'
import { notifyToast } from '@/components/shared/toast'
import { formatTime } from '@/lib/format'
import type { Dispatch,SetStateAction } from 'react'
import type { TestPeople } from './use-test-people'
import { testSendFailure,testSendResult,type TestSendView } from './test-send-view'

type TestBroadcastContext = {
  testPeople: Pick<TestPeople, 'chosen'>
  /** 保存できた形を「変えていない」の基準にする。 */
  onPersisted: () => void
  isCurrent: () => boolean
  onDraftSaved: ((broadcast: ApiBroadcast) => void) | undefined
  persistDraft: (scheduledAt: string | null, saveAsDraft?: boolean, confirmedCount?: number, autosaveStep?: BroadcastStepKey | null) => Promise<ApiBroadcast | null>
  /** 予約の日時を決めてあれば、下書きにも残す。 */
  scheduledAtIso: () => string | null
  rejectValidation: (validationError: string) => void
  saveErrors: ReturnType<typeof useSaveFormErrors>
  setError: Dispatch<SetStateAction<string>>
  setTestHistory: Dispatch<SetStateAction<TestSendView[]>>
  setTestResult: Dispatch<SetStateAction<TestSendView | null>>
  setTestSending: Dispatch<SetStateAction<boolean>>
  setTestRetryBlocked: Dispatch<SetStateAction<boolean>>
  validate: () => string
}

export async function testBroadcast({ testPeople, onPersisted, isCurrent, onDraftSaved, persistDraft, scheduledAtIso, rejectValidation, saveErrors, setError, setTestHistory, setTestResult, setTestSending, setTestRetryBlocked, validate }: TestBroadcastContext) {
    const validationError = validate()
    if (validationError) {
      rejectValidation(validationError)
      return
    }
    setTestSending(true)
    setTestRetryBlocked(false)
    setError('')
    setTestResult(null)
    const at = formatTime(new Date())
    let attempted = false
    let acknowledged = false
    try {
      const draft = await persistDraft(scheduledAtIso(), true)
      if (!draft || !isCurrent()) return
      // BROADCAST-16: テスト送信でも下書きが増えるので、一覧と
      // フォルダ件数を読み直してもらう。
      onDraftSaved?.(draft)
      onPersisted()
      attempted = true
      const res = await api.broadcasts.testSend(draft.id, testPeople.chosen)
      acknowledged = res.success
      /*
       * **HTTPの成功と配信の成功は分ける。** 全員に失敗しても
       * `success: true` で `sent/failed` が返るので、共通の分類
       * （全員失敗=エラー、一部失敗=要対応、全員成功=成功）を通す。
       */
      const view = res.success
        ? testSendResult(res.sent ?? 0, res.failed ?? 0, at)
        : testSendFailure(at)
      setTestResult(view)
      setTestHistory((history) => [view, ...history])
      if (acknowledged) notifyToast(view.message, { tone: view.kind === 'success' ? 'success' : view.kind === 'error' ? 'error' : 'info' })
      return acknowledged
    } catch (saveFailure) {
      if (acknowledged) { notifyToast('送信は受け付けました。表示を読み直してください。'); return true }
      const commonVarFailure = commonVarTestFailureMessage(saveFailure)
      if (commonVarFailure) {
        const view = { kind: 'error' as const, message: commonVarFailure }
        setTestResult(view)
        setTestHistory(history => [view, ...history])
        return false
      }
      // 断られた時（人数・登録の変更・10秒制限など）は、1通も送っていない。理由を出し、送り直せるようにする。
      if (attempted && saveFailure instanceof ApiError && saveFailure.status >= 400 && saveFailure.status < 500) {
        const view = { kind: 'error' as const, message: `${at} 送っていません。${japaneseDetailOf(saveFailure) || '画面を読み直してから、もう一度お試しください。'}` }
        setTestResult(view)
        setTestHistory((history) => [view, ...history])
        return false
      }
      const fieldFailure = saveErrors.capture(saveFailure);
      setTestRetryBlocked(attempted)

      const view = attempted ? { kind: 'error' as const, message: `${at} 送信の結果を確認できませんでした。届いている可能性があるため、配信の記録を確認してください。` } : testSendFailure(at)
      { if (!fieldFailure)
      setTestResult(view) }
      setTestHistory((history) => [view, ...history])
      return false
    } finally {
      setTestSending(false)
    }
  }
