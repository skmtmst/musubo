'use client'

import { useState } from 'react'
import type { EntryRoute } from '@line-crm/shared'
import { ApiError, api, fetchApi } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { describeApiFailure, japaneseDetailOf } from '@/components/shared/api-error-message'
import Dialog from '@/components/shared/dialog'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select'
import { Field } from '@/components/shared/form-controls'
import Notice, { NoticeStack } from '@/components/shared/notice'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { TextField } from '@/components/shared/text-field'
import { referralUrl } from './qr-dialog'
import { givesCoupon, redirectsInCircle } from './redirect-target'
import { routeSlug } from './route-form'
import { ROUTE_CONFLICT_REASON, isRouteVersionConflict, useRouteConflict } from './use-route-conflict'
import styles from './detail.module.css'

export type RouteEndChoice = 'stop' | 'redirect' | 'delete'

const CHOICES: ReadonlyArray<{ value: RouteEndChoice; title: string; note: string; confirm: string }> = [
  { value: 'stop', title: '新しい人を受けるのをやめる（おすすめ）', note: 'URLは残し、「このページは利用できません」と表示します。', confirm: '受けるのをやめる' },
  { value: 'redirect', title: '別の友だち追加URLへ送るようにする', note: '印刷ずみのQRコードを別の経路へつなぎます。', confirm: '別のリンクへ送る' },
  { value: 'delete', title: 'このまま削除する', note: '利用履歴がない経路だけ完全に削除できます。元には戻せません。', confirm: 'この経路を削除する' },
]

/** 選んだ操作ごとの、窓の題と起きること。止めるだけの人に「削除しますか」と聞かない。 */
const CONSEQUENCES: Record<RouteEndChoice, { question: string; description: string; lead: string; url: string }> = {
  stop: { question: 'の受付を止めますか？', description: 'あとで「…」から受付を再開できます。', lead: '止めると、次のことが起きます',
    url: '貼り付けたURL・QRコード：開いた人に「このページは利用できません」と出ます' },
  redirect: { question: 'を別のリンクへ送りますか？', description: 'このURLを開いた人を、選んだ友だち追加URLへ送ります。', lead: '送ると、次のことが起きます',
    url: '貼り付けたURL・QRコード：そのまま使えて、選んだ友だち追加URLが開きます' },
  delete: { question: 'を削除しますか？', description: '削除すると同じURLは開けなくなります。', lead: '削除すると、次のことが起きます',
    url: '貼り付けたURL・QRコード：このURLを置いた投稿や広告から開けなくなります（差し替えが必要）' },
}

/** 受付を止める・別リンクへ送る・削除するを確かめる窓。 */
export default function RouteEndDialog({ route, routes, accountName, initialChoice, friendAddCount, canDelete, onUpdated, onLatest, onDeleted, onClose }: {
  route: EntryRoute
  routes: EntryRoute[]
  accountName: string
  initialChoice: RouteEndChoice
  friendAddCount: number | null
  canDelete: boolean
  onUpdated: (route: EntryRoute, choice: 'stop' | 'redirect') => void
  /** ほかの人の変更とぶつかった時に読んだ、最新の経路。 */
  onLatest: (route: EntryRoute) => void
  onDeleted: () => void
  onClose: () => void
}) {
  const saveErrors = useSaveFormErrors()
  const [choice, setChoice] = useState(initialChoice)
  // 誤って送り先を決めないよう、先頭の候補を自動で選ばない。
  const [targetId, setTargetId] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { active, conflicted, mark, notice } = useRouteConflict(route.id, onLatest)

  const apply = async () => {
    if (busy || conflicted || (choice === 'delete' && confirmation !== route.name)) return
    if (choice === 'delete' && !canDelete) {
      setChoice('stop')
      setError('完全削除には管理者権限が必要です。受付停止を選んでください。')
      return
    }
    const target = routes.find((candidate) => candidate.id === targetId && candidate.id !== route.id)
    if (choice === 'redirect' && !target) { setError('転送先のリンクを選んでください'); return }
    setBusy(true)
    setError('')
    try {
      if (choice === 'delete') {
        const result = await fetchApi<{ success: boolean; error?: string }>(`/api/entry-routes/${encodeURIComponent(route.id)}`, {
          method: 'DELETE',
          body: JSON.stringify({ confirmationName: confirmation }),
        })
        if (!active.current) return
        if (!result.success) throw new Error(result.error)
        onDeleted()
        return
      }
      // 送り先は、末尾を変えても使え続ける元の識別子で持つ。
      const change = choice === 'redirect' ? { redirectUrl: referralUrl(target!.refCode) } : { isActive: false }
      const result = await api.entryRoutes.update(route.id, { ...change, expectedUpdatedAt: route.updatedAt })
      if (!active.current) return
      if (!result.success) throw new Error(result.error)
      onUpdated(result.data ?? { ...route, ...change }, choice)
    } catch (cause) {
      if (!active.current) return
      if (isRouteVersionConflict(cause)) { mark(); return }
      if (saveErrors.capture(cause)) return
      setError(cause instanceof ApiError && (cause.code === 'ENTRY_ROUTE_IN_USE' || cause.code === 'ENTRY_ROUTE_NAME_CONFIRMATION_MISMATCH')
        ? japaneseDetailOf(cause) || describeApiFailure(cause, '削除')
        : choice === 'redirect' && cause instanceof ApiError && (cause.status === 400 || cause.status === 409) && japaneseDetailOf(cause)
          ? japaneseDetailOf(cause)
        : '選んだ処理を完了できませんでした。状態を読み直してから、もう一度お試しください。')
    } finally {
      if (active.current) setBusy(false)
    }
  }

  const consequence = CONSEQUENCES[choice]
  const selected = choice === 'redirect' ? routes.find((candidate) => candidate.id === targetId) : undefined
  const customer = !selected ? consequence.url
    : `${route.isActive ? '' : '受付を再開したあと、'}このURLやQRコードを開いたお客さまは、「${selected.name}」の友だち追加へ進みます。`
  const targets = routes.filter((candidate) => candidate.id !== route.id).map((candidate) => {
    const blocked = !candidate.isActive ? '受付を止めているため選べません'
      : redirectsInCircle(route.id, candidate, routes) ? '送り合いになるため選べません' : undefined
    return { ...entityOptionMetadata(candidate), value: candidate.id, label: `${candidate.name}（${routeSlug(candidate)}）`, disabled: Boolean(blocked), description: blocked }
  })

  return (
    <SaveErrorScope errors={saveErrors}>
      <Dialog
        open
        title={`「${route.name}」${consequence.question}`}
        description={`このURLは ${route.createdAt.slice(5, 10).replace('-', '/')} に作られました。${consequence.description}`}
        tone="destructive"
        designNode="UIaM7"
        designWidth={840}
        busy={busy}
        confirmDisabled={conflicted || (choice === 'delete' && confirmation !== route.name)}
        confirmDisabledReason={conflicted ? ROUTE_CONFLICT_REASON : undefined}
        error={error || undefined}
        confirmLabel={CHOICES.find((item) => item.value === choice)!.confirm}
        onConfirm={apply}
        onCancel={() => { if (!busy) onClose() }}
      >
        <div className={styles.endBody}>
          {notice}
          <OperationTargetSummary accounts={[{ id: route.lineAccountId ?? '', name: accountName, label: '受付先アカウント' }]} />
          {route.poolId || !route.lineAccountId ? <p className="text-body">受付先の全アカウントは確認できません。</p> : null}
          <NoticeStack><Notice tone="warn" role="alert" heading={consequence.lead}>
            <ul className={styles.endEffects}>
              <li>{customer}</li>
              <li>{`これまでに来た人の記録：${friendAddCount == null ? '' : `${formatNumber(friendAddCount)} 人の`}流入元と成果は過去の記録として残ります`}</li>
              <li>{choice === 'redirect' ? 'これから来る人：人数・タグ・シナリオは、送り先の設定で動きます' : '追加時の動き：新しい友だちへのタグ付けとシナリオ開始が止まります'}</li>
            </ul>
          </Notice>
          <Notice tone="success">この経路から来た友だちと、付いたタグ・進んでいるシナリオは消えません。</Notice></NoticeStack>
          <SaveErrorField names={['inflow-delete-choice', 'value', 'deleteChoice']}><RadioCardGroup legend="どうしますか？" legendVisible className={styles.endChoices}>
            {CHOICES.filter((item) => item.value !== 'delete' || canDelete).map((item) => (
              <RadioCard key={item.value} name="inflow-delete-choice" value={item.value} checked={choice === item.value} disabled={busy || (item.value === 'redirect' && givesCoupon(route))}
                onChange={() => { setChoice(item.value); setError('') }} title={item.title} note={item.value === 'redirect' && givesCoupon(route) ? 'クーポンを渡すURLは、別のリンクへ送れません。' : item.note} />
            ))}
          </RadioCardGroup></SaveErrorField>
          {choice === 'redirect' ? (
            <Field label="転送先のリンク" required note="先頭を自動で選ぶことはしません。必ず選んでください。">
              <SaveErrorField names={['redirectTargetId', 'redirect_target_id', 'redirectUrl', 'redirect_url']}><EntitySelect aria-label="転送先のリンク" id="inflow-redirect-target" size="full"
                value={targetId} disabled={busy} onChange={setTargetId}
                options={[
                  { value: '', label: '選んでください' },
                  ...targets,
                ]} /></SaveErrorField>
            </Field>
          ) : null}
          {choice === 'delete' ? (
            <Field label={`完全削除するには「${route.name}」と入力`} note="空白や大文字・小文字も含め、現在の経路名と同じ入力が必要です。">
              <TextField id="inflow-delete-confirmation" value={confirmation} disabled={busy} autoComplete="off"
                onChange={(event) => setConfirmation(event.target.value)} />
            </Field>
          ) : null}
        </div>
      </Dialog>
    </SaveErrorScope>
  )
}
