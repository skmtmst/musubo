import { ArrowRight, Upload } from 'lucide-react'
import Button from '@/components/shared/button'
import { formatNumber } from '@/lib/format'
import type { RichMenuCreateHost } from '@/lib/rich-menu-create-host'

const UNKNOWN_SIZE = 'メニューのサイズを確認できないため'
const RETRY = '。画面を読み直すか新しく作り直してください'

/** 統括のリッチメニュー作成の下の帯（キャンセル・下書きを保存・配る／次へ）。サイズが分からない間は保存も配布も止める。 */
export function HqRichMenuFooterActions({ host, publishStep, busy, cropPending = false, saving, sizeKnown, nextText, onSave, onNext }: {
  host: RichMenuCreateHost
  publishStep: boolean
  busy: boolean
  /** 画像の範囲を確定している間は、未確定の画像が抜けたまま保存・終了しないよう下書き保存とキャンセルを止める。 */
  cropPending?: boolean
  saving: boolean
  sizeKnown: boolean
  nextText: string
  onSave: (distribute: boolean) => void
  onNext: () => void
}) {
  const draftBlocked = busy || cropPending
  const saveBlocked = draftBlocked || !host.canOperate || !sizeKnown
  const activeMode = host.savingMode ?? null
  const draftBusy = activeMode ? (saving || host.busy) && activeMode === 'draft' : !publishStep && saving
  const distributeBusy = activeMode ? (saving || host.busy) && activeMode === 'publish' : (saving || host.busy)
  const saveButton = (
    <Button
      type="button"
      disabled={saveBlocked}
      title={!sizeKnown ? `${UNKNOWN_SIZE}保存できません${RETRY}` : cropPending ? '画像の範囲を決めてください' : undefined}
      busy={draftBusy}
      busyLabel="保存中…"
      onClick={() => onSave(false)}
    >
      下書きを保存
    </Button>
  )
  return (
    <>
      <Button type="button" onClick={host.onCancel} disabled={draftBlocked}>キャンセル</Button>
      {saveButton}
      {publishStep ? (
        <Button
          type="button"
          variant="primary"
          disabled={saveBlocked}
          title={!sizeKnown ? `${UNKNOWN_SIZE}配布できません${RETRY}` : '保存したあとに、配る前の確認へ進みます'}
          busy={distributeBusy}
          busyLabel="保存しています…"
          onClick={() => onSave(true)}
        >
          <Upload size={16} aria-hidden="true" />
          {host.selectedCount > 0 ? `${formatNumber(host.selectedCount)} アカウントへ配る` : 'アカウントへ配る'}
        </Button>
      ) : (
        <Button type="button" variant="primary" disabled={busy} busy={saving} busyLabel="保存中…" onClick={onNext}>
          {nextText}
          <ArrowRight size={16} aria-hidden="true" />
        </Button>
      )}
    </>
  )
}
