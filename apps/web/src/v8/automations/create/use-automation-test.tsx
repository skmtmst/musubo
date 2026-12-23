'use client'

import { describeApiFailure, isSaveConflict } from '@/components/shared/api-error-message'
import { useSaveFormErrors } from '@/components/shared/save-form-errors'
import { api, ApiError, type AutomationDraftAction, type AutomationDraftDetail } from '@/lib/api'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { canonicalJson, draftFingerprint, FormSnapshot, newOperationKey, TestConfirmation, TestRunRecord, testRunStatusLabel } from './draft-model'
import { StoredDraft, writeStoredDraft } from './draft-storage'

export function useAutomationTest({
  selectedAccountId, testFriendId, savedDraft, setError,
  prepareRunningRef, setPreparingTest, setNotice, bindAccountDraft,
  selectedAccountRef, describeDraftActions, setTestConfirmation, saveErrors,
  setTestRun, formStashRef, testConfirmation, testRunningRef,
  testTicketRef, setTesting,
}: {
  selectedAccountId: string | null
  testFriendId: string
  savedDraft: StoredDraft | null
  setError: Dispatch<SetStateAction<string>>
  prepareRunningRef: RefObject<boolean>
  setPreparingTest: Dispatch<SetStateAction<boolean>>
  setNotice: Dispatch<SetStateAction<string>>
  bindAccountDraft: (accountId: string, draft: StoredDraft | null) => void
  selectedAccountRef: RefObject<string | null>
  describeDraftActions: (list: AutomationDraftAction[], refs: AutomationDraftDetail["commonActionRefs"], versions: AutomationDraftDetail["commonActionVersions"]) => { contents: string[]; effects: string[]; unconfirmed: boolean; }
  setTestConfirmation: Dispatch<SetStateAction<TestConfirmation | null>>
  saveErrors: ReturnType<typeof useSaveFormErrors>
  setTestRun: Dispatch<SetStateAction<TestRunRecord | null>>
  formStashRef: RefObject<Record<string, FormSnapshot>>
  testConfirmation: TestConfirmation | null
  testRunningRef: RefObject<boolean>
  testTicketRef: RefObject<number>
  setTesting: Dispatch<SetStateAction<boolean>>
}) {
  const askOnePersonTest = async () => {
    const accountId = selectedAccountId
    const friendId = testFriendId.trim()
    const draft = savedDraft
    if (!draft || !accountId) {
      setError('実際に送る内容を確認するため、先に下書きを保存してください')
      return
    }
    if (!friendId) {
      setError('試す友だちのIDを入力してください')
      return
    }
    if (prepareRunningRef.current) return
    prepareRunningRef.current = true
    setPreparingTest(true)
    setError('')
    setNotice('')
    try {
      const detail = await api.automations.getDraft(draft.id, accountId)
      if (!detail.success) throw new Error(detail.error)
      // 別のタブで作り直されていたら、こちらの控えも新しい版へ合わせる。
      if (detail.data.draftVersionId !== draft.draftVersionId) {
        const refreshed = { id: draft.id, draftVersionId: detail.data.draftVersionId }
        writeStoredDraft(accountId, refreshed)
        bindAccountDraft(accountId, refreshed)
      }
      if (selectedAccountRef.current !== accountId) return
      const refs = detail.data.commonActionRefs ?? []
      const described = describeDraftActions(
        detail.data.actions, refs, detail.data.commonActionVersions ?? {},
      )
      /*
       * 利用版や中身を確認できない共通アクションがある場合は確認画面を開かず、
       * 未確認の内容が送信されるのを防ぐ。
       */
      if (described.unconfirmed || refs.some((ref) => !ref.versionId)) {
        setError('共通アクションの内容を確認できませんでした。編集を開き直して確かめてから、もう一度試してください')
        return
      }
      setTestConfirmation({
        accountId,
        draftId: draft.id,
        draftVersionId: detail.data.draftVersionId,
        fingerprint: draftFingerprint(detail.data),
        actionsFingerprint: canonicalJson(detail.data.actions),
        friendId,
        contents: described.contents,
        effects: described.effects,
        // 確認時に表示した共通アクションの版一覧を実行前の照合用に引き継ぐ。
        commonActionExpectations: refs.map((ref) => ({
          stepId: ref.stepId,
          commonActionId: ref.commonActionId,
          versionId: ref.versionId ?? '',
        })),
        // 確認ダイアログを開くたびに新しい冪等キーを発行し、同一確認の再試行だけをまとめる。
        operationKey: newOperationKey(),
      })
    } catch (caught) {
      if (selectedAccountRef.current !== accountId) return
      const fieldFailure = saveErrors.capture(caught)
      { if (!fieldFailure)

      setError(
        describeApiFailure(caught, '読み込み'),
      ) }
    } finally {
      prepareRunningRef.current = false
      setPreparingTest(false)
    }
  }

  /**
   * 確認した内容と最新の下書きが一致するときだけ1人テストを送信する。
   * 送信直前に画面側でも指紋照合して早期通知しつつ、最終防御として Worker 側でも
   * versionId（版ID＋中身指紋）を DB の最新状態と照合し不一致なら 409 で止める。
   */
  /**
   * 受け付けた1人テスト実行の状態を再取得する。店舗が切り替わっていたら上書きしない。
   */
  const refreshTestRun = async (record: TestRunRecord, accountId: string): Promise<void> => {
    try {
      const detail = await api.automations.getRun(record.runId)
      if (!detail.success) return
      if (selectedAccountRef.current !== accountId) return
      const next = { ...record, status: detail.data.status }
      setTestRun((current) => current && current.runId === record.runId ? next : current)
      const stashed = formStashRef.current[accountId]
      if (stashed?.testRun?.runId === record.runId) stashed.testRun = next
    } catch (saveFailure) {
      saveErrors.capture(saveFailure)
      // 読み直しの失敗は黙る。古い状態のまま残し、押せばまた読める。
    }
  }

  const runOnePersonTest = async () => {
    const pending = testConfirmation
    if (!pending || testRunningRef.current) return
    testRunningRef.current = true
    // 送信前の読み取りに取消世代を付け、「やめる」で世代が進んだ場合は送信へ進まない。
    const ticket = testTicketRef.current + 1
    testTicketRef.current = ticket
    setTesting(true)
    setError('')
    const sameAccount = () => selectedAccountRef.current === pending.accountId
    try {
      const latest = await api.automations.getDraft(pending.draftId, pending.accountId)
      if (!latest.success) throw new Error(latest.error)
      /*
       * 下書きの版と中身に加え、確認した共通アクションの利用版も最新と照合する。
       * 共通アクション側の版切替は下書きの版IDを変えないため、送信前にここで検知する（最終照合は Worker）。
       */
      const latestRefs = latest.data.commonActionRefs ?? []
      const commonActionsUnchanged = latestRefs.length === pending.commonActionExpectations.length
        && pending.commonActionExpectations.every((expected) => {
          const current = latestRefs.find((ref) => ref.stepId === expected.stepId)
          return current?.commonActionId === expected.commonActionId
            && current?.versionId === expected.versionId
        })
      if (
        latest.data.draftVersionId !== pending.draftVersionId
        || draftFingerprint(latest.data) !== pending.fingerprint
        || !commonActionsUnchanged
      ) {
        if (sameAccount()) {
          setTestConfirmation(null)
          setError('確認したあとに下書きが変わりました。送っていません。もう一度、送る内容を確認してください')
        }
        return
      }
      // 読み取り待ちの間に取り消されていた場合は送信しない。
      if (ticket !== testTicketRef.current) return
      const result = await api.automations.test(
        pending.draftId, pending.accountId, pending.friendId, pending.draftVersionId,
        pending.operationKey, pending.commonActionExpectations,
      )
      if (!result.success) throw new Error(result.error)
      if (!sameAccount()) {
        /*
         * 待機中に店舗が切り替わった場合は現在の画面に成否を出さず、
         * 元の店舗の控えへ実行IDを保存して戻った際に状態を確認できるようにする。
         */
        const stashed = formStashRef.current[pending.accountId]
        if (stashed) {
          stashed.testRun = {
            runId: result.data.runId, status: result.data.status,
            accountId: pending.accountId, at: Date.now(),
          }
        }
        return
      }
      setTestConfirmation(null)
      const record: TestRunRecord = {
        runId: result.data.runId, status: result.data.status,
        accountId: pending.accountId, at: Date.now(),
      }
      setTestRun(record)
      const stashed = formStashRef.current[pending.accountId]
      if (stashed) stashed.testRun = record
      setNotice(`1人テストを受け付けました（${testRunStatusLabel(result.data.status)}）。結果は下の実行から確認できます。`)
    } catch (caught) {
      // 待っている間に店を替えたら、前の店の成否をこの画面へ書かない。
      if (!sameAccount()) return
      const fieldFailure = saveErrors.capture(caught)
      // 取り消し後の失敗は送信していないためエラーを出さずに閉じる。
      if (ticket !== testTicketRef.current) {
        setTestConfirmation(null);

        return
      }
      // Worker が「確認したときと違う」と返したときも、画面側で気づいたときと
      // 同じ扱いにする。古い確認を開いたままにしない。
      if (isSaveConflict(caught) || (caught instanceof ApiError && caught.code === 'version_conflict')) {
        setTestConfirmation(null)
      }
      { if (!fieldFailure)
      setError(
        describeApiFailure(caught, '送信'),
      ) }
    } finally {
      testRunningRef.current = false
      setTesting(false)
    }
  }

  /**
   * DETAIL-13の再開入口。新規作成はいつも新しい下書きを作るが、
   * 前に保存した下書きがあるなら「開く」ことをここで選べる。
   */

  return { refreshTestRun, askOnePersonTest, runOnePersonTest }
}
