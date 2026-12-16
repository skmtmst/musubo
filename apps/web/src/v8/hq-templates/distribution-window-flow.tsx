'use client'

/*
 * 統括のひな形の「アカウントへ配る」窓の流れ（Pen hq-distribute-popup gmJsh・E19N3U）。
 * 選ぶ・確かめる・配る・結果の切り替えと表の中身をここで組み、保存・配る仕組みは呼ぶ側の関数を使う。
 */
import type { ReactNode } from 'react'
import { ArrowLeft, Check, Send } from 'lucide-react'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import Select from '@/components/shared/select'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import type { DistributionMode, DistributionResult, Preflight } from '@/lib/hq-templates-api'
import { formatNumber } from '@/lib/format'
import DistributionWindow, { type DistributionWindowStep } from './distribution-window'
import { ChooseStep, ConfirmStep, ResultStep, RetryIcon, RunStep, type ConfirmRow, type OutcomeRow, type WindowAccount } from './distribution-window-steps'
import { choiceKey, failedStores } from './definition'

const MODE_LABELS: Record<DistributionMode, string> = { create: '新しく作る', overwrite: '上書き', alias: '別名で作る' }
const ITEM_KINDS: Record<string, string> = { folder: 'タググループ', rich_menu: 'リッチメニュー', form: '回答フォーム', friend_field: '友だち情報欄', media: '登録メディア', template: 'テンプレート' }

export type DistributionWindowFlowProps = {
  title: string; titleContent?: ReactNode
  stage: 'accounts' | 'duplicates' | 'result'
  busy: boolean; error?: string
  revision?: number
  accounts: WindowAccount[]
  accountOf: (id: string) => WindowAccount
  selected: string[]; onSelected: (ids: string[]) => void
  search: string; onSearch: (value: string) => void
  folders?: ReactNode; collapsedFolders?: ReactNode
  /** ① の配布状況（未配布・版n を配布済み・新しい版あり など）。 */
  received: (id: string) => { label: string; tone: 'neutral' | 'info' | 'warning' | 'success' } | null
  /** ① の［本文を変更する］と行の下の欄（文字のメッセージだけ）。 */
  textAction?: (id: string) => ReactNode; textEditor?: (id: string) => ReactNode
  /** ② の「項目」の欄（本文（一括と同じ）・タグの札 など）。 */
  itemLabel: (id: string) => ReactNode
  /** ① の表の下に出す1行（回答フォームと一緒に配る友だち情報欄 など）。 */
  chooseNote?: string
  preflight: Preflight | null
  choices: Record<string, DistributionMode>; onChoice: (key: string, mode: DistributionMode) => void
  storeMode: (accountId: string) => DistributionMode | ''
  onStoreMode: (accountId: string, mode: DistributionMode) => void
  bulkMode: '' | DistributionMode; onBulk: (mode: '' | DistributionMode) => void
  expired: boolean; resolvable: boolean; pendingRun: string | null
  result: DistributionResult | null
  onCheck: (ids: string[]) => void
  onBack: () => void
  onRun: () => void
  onRecheckResult: () => void
  onClose: () => void
}

const outcome = (store: DistributionResult['stores'][number], failed: boolean): Pick<OutcomeRow, 'state' | 'detail'> => {
  if (failed) return { state: 'failed', detail: store.reason || '配れませんでした。アカウントの今の版を確かめ直してください。' }
  if (store.status !== 'succeeded') return { state: store.status === 'staged' ? 'running' : 'waiting' }
  return { state: 'succeeded', detail: store.counts.overwritten ? '上書きしました' : store.counts.aliased ? '別名で作りました' : store.counts.reused ? '既存を使いました' : '新しく作りました' }
}

export default function DistributionWindowFlow(props: DistributionWindowFlowProps) {
  const { stage, busy, preflight, result } = props
  const failures = result ? failedStores(result) : []
  const successes = result?.stores.filter((store) => store.status === 'succeeded') ?? []
  const done = Boolean(result && result.status !== 'running')
  const step: DistributionWindowStep = stage === 'accounts' ? 'choose' : stage === 'duplicates' ? 'confirm' : done ? 'result' : 'run'
  const outcomeRows = (withRetry: boolean): OutcomeRow[] => (result?.stores ?? []).map((store) => {
    const failed = failures.includes(store)
    return { account: props.accountOf(store.accountId), ...outcome(store, failed),
      action: withRetry && failed ? <Button size="compact" disabled={busy} onClick={() => props.onCheck([store.accountId])}>このアカウントだけ配り直す</Button> : undefined }
  })
  const count = (key: 'created' | 'overwritten' | 'aliased') => formatNumber(successes.reduce((sum, store) => sum + store.counts[key], 0))

  if (step === 'choose') {
    const shownIds = props.accounts.map((account) => account.id)
    return <DistributionWindow title={props.title} titleContent={props.titleContent} step={step} busy={busy} error={props.error} onClose={props.onClose}
      lead={props.revision != null ? `配る版：版${props.revision}（保存済みのひな形）` : undefined}
      actions={<>
        <Button variant="secondary" disabled={busy} onClick={props.onClose}>キャンセル</Button>
        <Button variant="primary" aria-label={`${props.selected.length}アカウントの重複を確認`} disabled={busy || !props.selected.length} onClick={() => props.onCheck(props.selected)}><Check size={16} aria-hidden="true" />{`選んだ ${props.selected.length} アカウントを確かめる`}</Button>
      </>}>
      <ChooseStep folders={props.folders} collapsedFolders={props.collapsedFolders} accounts={props.accounts} selected={props.selected} busy={busy}
        search={props.search} onSearch={props.onSearch} status={props.received} rowAction={props.textAction} rowDetail={props.textEditor}
        onToggle={(id, on) => props.onSelected(on ? [...props.selected, id] : props.selected.filter((item) => item !== id))}
        onToggleAll={(on) => props.onSelected(on ? [...new Set([...props.selected, ...shownIds])] : props.selected.filter((id) => !shownIds.includes(id)))} />
      {props.chooseNote ? <Notice tone="success" density="compact" message={props.chooseNote} /> : null}
    </DistributionWindow>
  }

  if (step === 'confirm' && preflight) {
    const rows: ConfirmRow[] = preflight.stores.map((store) => {
      const main = store.items[0]
      const duplicates = store.items.filter((item) => item.duplicate)
      const allowed = [...new Set(duplicates.flatMap((item) => item.allowedModes))]
      const reuse = store.items.some((item) => item.operation === 'reuse')
      const account = props.accountOf(store.accountId)
      return {
        account, warnings: store.warnings, item: props.itemLabel(store.accountId),
        version: main?.duplicate ? (store.targetVersion?.version != null ? `版${store.targetVersion.version}（同じ名前がある）` : '同じ名前がある') : 'まだ無い',
        mode: !duplicates.length || allowed.length === 0 ? MODE_LABELS.create
          : <SaveErrorField names={['mode']}><Select aria-label={`${account.name}の配布方法`} size="full" disabled={busy} value={props.storeMode(store.accountId)}
            onChange={(next) => props.onStoreMode(store.accountId, next as DistributionMode)}
            options={[{ value: '', label: '選んでください' }, ...(['overwrite', 'alias'] as const).filter((mode) => allowed.includes(mode)).map((mode) => ({ value: mode, label: reuse && mode === 'overwrite' ? '既存を使う' : MODE_LABELS[mode] }))]} /></SaveErrorField>,
        extras: store.items.slice(1).filter((item) => item.duplicate).map((item) => ({
          key: item.sourceId, name: item.name, kind: ITEM_KINDS[item.itemKind] ?? item.itemKind,
          version: typeof item.expectedRevision === 'number' || /^\d+$/.test(String(item.expectedRevision ?? '')) ? `版${item.expectedRevision}` : item.expectedRevision != null ? '同じ名前がある' : '新規',
          mode: <SaveErrorField names={['choices']}><Select aria-label={`${account.name} ${item.name}の配布方法`} size="full" disabled={busy} value={props.choices[choiceKey(store.accountId, item.sourceId)] ?? ''}
            onChange={(next) => props.onChoice(choiceKey(store.accountId, item.sourceId), next as DistributionMode)}
            options={[{ value: '', label: '選んでください' }, ...(item.operation === 'reuse' ? ['overwrite'] as const : ['overwrite', 'alias'] as const).filter((mode) => item.allowedModes.includes(mode)).map((mode) => ({ value: mode, label: item.operation === 'reuse' && mode === 'overwrite' ? '既存を使う' : MODE_LABELS[mode] }))]} /></SaveErrorField>,
        })),
      }
    })
    const duplicateCount = preflight.stores.filter((store) => store.items.some((item) => item.duplicate)).length
    const n = preflight.stores.length
    return <DistributionWindow title={props.title} titleContent={props.titleContent} step={step} busy={busy} error={props.error} onClose={props.onClose}
      lead={!props.resolvable && !props.expired ? '配布方法を選ぶと配れます' : '\u00a0'}
      actions={<>
        <Button variant="secondary" disabled={busy} onClick={props.onBack}><ArrowLeft size={16} aria-hidden="true" />戻る</Button>
        {props.expired ? <Button variant="secondary" disabled={busy} onClick={() => props.onCheck(preflight.stores.map((store) => store.accountId))}>今の版を確かめ直す</Button> : null}
        <Button variant="primary" disabled={busy || props.expired || !props.resolvable || Boolean(props.pendingRun)} onClick={props.onRun}><Send size={16} aria-hidden="true" />{props.expired ? 'この内容で配る' : `この内容で ${n} アカウントへ配る`}</Button>
      </>}>
      <ConfirmStep count={n} duplicateCount={duplicateCount} rows={rows} expired={props.expired}
        bulk={<SaveErrorField names={['bulkMode', 'bulk_mode']}><Select aria-label="一括の配布方法" size="full" disabled={busy || duplicateCount === 0} value={props.bulkMode}
          onChange={(next) => props.onBulk(next as '' | DistributionMode)}
          options={[{ value: '', label: '一括の配布方法：選ぶ' }, { value: 'overwrite', label: '一括の配布方法：上書き' }, { value: 'alias', label: '一括の配布方法：別名で作る' }]} /></SaveErrorField>} />
    </DistributionWindow>
  }

  if (step === 'result' && result) {
    return <DistributionWindow title={props.title} titleContent={props.titleContent} step={step} busy={busy} error={props.error} onClose={props.onClose}
      actions={<>
        <Button variant="secondary" disabled={busy} onClick={props.onClose}>閉じる</Button>
        {failures.length ? <Button variant="primary" disabled={busy} onClick={() => props.onCheck(failures.map((store) => store.accountId))}><RetryIcon />{`失敗 ${failures.length} アカウントを再確認`}</Button> : null}
      </>}>
      <ResultStep succeeded={successes.length} failed={failures.length} rows={outcomeRows(true)} counts={`新規 ${count('created')}件・上書き ${count('overwritten')}件・別名 ${count('aliased')}件。`} />
    </DistributionWindow>
  }

  /* ③ 配る（結果がまだ分からないときも、閉じずに確かめ直すだけ）。 */
  const total = result?.stores.length ?? preflight?.stores.length ?? props.selected.length
  return <DistributionWindow title={props.title} titleContent={props.titleContent} step="run" busy={busy} error={props.error} locked onClose={props.onClose}
    actions={<Button variant="primary" disabled>配っています…</Button>}>
    <RunStep finished={successes.length + failures.length} total={total} rows={outcomeRows(false)} unknown={!result} busy={busy} onRecheck={props.onRecheckResult} />
  </DistributionWindow>
}
