'use client'
import { useEffect, useState } from 'react'
import type { VisitStampIssuedCard, VisitStampReward } from '@line-crm/shared'
import { withHonorific } from '@line-crm/shared'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import Button from '@/components/shared/button'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import Select from '@/components/shared/select'
import { TextField } from '@/components/shared/text-field'
import { Field as SharedField, FieldError } from '@/components/shared/form-controls'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import { useFormErrors, type FormErrors } from '@/lib/use-form-errors'
import { requiredInputReason } from '@/lib/required-input-reason'
import { LEGACY_CORRECTION_NO_VISIT, MILESTONE_REVOKE_CONFIRM } from './milestone'
import styles from './visit-stamps.module.css'

/*
 * 案A（紙のカードと同じ決まり）の店の窓。
 * - 失効：1回に1枚。最初は何も選ばない。選んだカードの未使用の特典だけが使えなくなる。
 * - 旧ルールの返却分：記録の行の「…」から開き、「今のカードへ移す」か「旧特典として使う」を選ぶ。断る理由はサーバーの言葉を出す。
 */

function CheckedField({ id, label, fields, name, children }: { id: string; label: string; fields: FormErrors; name: string; children: React.ReactNode }) {
  return <SharedField label={label} htmlFor={id} requirement={fields.requirement(name)}>{children}<FieldError id={`${id}-error`}>{fields.error(name)}</FieldError></SharedField>
}
const checkedProps = (fields: FormErrors, name: string, id: string) => ({ ...fields.bind(name), id, invalid: fields.invalid(name), 'aria-describedby': fields.invalid(name) ? `${id}-error` : undefined })

const jpDate = (iso: string) => new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(iso))

/** 失効の選択肢に出すカード。失効・期限切れ済みは出さない。今のカードは使える特典が無くても出す。 */
export function revocableCards(current: VisitStampIssuedCard | null, previous: readonly VisitStampIssuedCard[]): VisitStampIssuedCard[] {
  const live = (card: VisitStampIssuedCard) => card.status !== 'revoked' && card.status !== 'expired'
  const usable = (card: VisitStampIssuedCard) => card.rewardGroups.some((group) => group.status === 'available' || group.status === 'selected')
  return [...(current && live(current) ? [current] : []), ...previous.filter((card) => card.issuedCardId !== current?.issuedCardId && live(card) && usable(card))]
}

/** 「発行 2026年4月1日・使える特典 1件・有効期限 2027年4月1日」。 */
export function revokeCardNote(card: VisitStampIssuedCard): string {
  const usable = card.rewardGroups.filter((group) => group.status === 'available' || group.status === 'selected').length
  return [`発行 ${jpDate(card.issuedAt)}`, `使える特典 ${usable}件`, card.expiresAt ? `有効期限 ${jpDate(card.expiresAt)}` : '有効期限なし'].join('・')
}

export function MilestoneRevokeDialog({ open, friendName, currentIssuedCardId, cards, busy, error, onCancel, onRevoke }: {
  open: boolean; friendName: string; currentIssuedCardId: string | null; cards: readonly VisitStampIssuedCard[]; busy: boolean; error?: string
  onCancel: () => void; onRevoke: (issuedCardId: string) => void
}) {
  const [picked, setPicked] = useState('')
  const fields = useFormErrors()
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 開いたときだけ選択と欄の印を空にする
  useEffect(() => { if (open) { setPicked(''); fields.reset() } }, [open])
  fields.define('card', '失効させるカード', () => (picked ? null : '失効させるカードを選んでください。'), { required: true })
  return (
    <Dialog open={open} contentLayout="form" tone="destructive" confirmation title="カードを失効させますか？" description={`${withHonorific(friendName)}のカードを1枚選んでください。${MILESTONE_REVOKE_CONFIRM}。元に戻せません。`}
      confirmLabel="失効させる" busy={busy} busyLabel="処理中…" error={error} onCancel={() => { if (!busy) onCancel() }}
      confirmMissingInput={{ prefix: '失効できません。', reason: requiredInputReason([{ label: '失効させるカード', value: picked, select: true }]), onPress: () => { fields.submit() } }}
      onConfirm={() => { if (fields.submit().length === 0) onRevoke(picked) }}>
      <div className={styles.dialogBody}>
        <CheckedField id="vs-revoke-card" label="失効させるカード" fields={fields} name="card">
          <div {...fields.bind('card')}>
            <RadioCardGroup legend="失効させるカード" invalid={fields.invalid('card')} aria-describedby={fields.invalid('card') ? 'vs-revoke-card-error' : undefined}>
              {cards.map((card) => (
                <RadioCard key={card.issuedCardId} name="vs-revoke-card" value={card.issuedCardId} checked={picked === card.issuedCardId} invalid={fields.invalid('card')}
                  onChange={() => { fields.clear('card'); setPicked(card.issuedCardId) }}
                  title={`${card.ordinal}枚目のカード${card.issuedCardId === currentIssuedCardId ? '（今のカード）' : ''}　${card.progress} / ${card.slotCount}`}
                  note={revokeCardNote(card)} />
              ))}
            </RadioCardGroup>
          </div>
        </CheckedField>
      </div>
    </Dialog>
  )
}

export type LegacyCorrectionChoice = 'transfer' | 'use'

/** 理由の例文は、選んだ使い方に合わせる。 */
export const LEGACY_REASON_EXAMPLE: Record<LegacyCorrectionChoice, string> = {
  transfer: '例：使用を取り消した分を今のカードへ',
  use: '例：取り消した旧特典をあらためて使った',
}

/** 返った分の2つの使い方。どうなるかを1行ずつ。 */
export function legacyChoiceNotes(count: number): Record<LegacyCorrectionChoice, string> {
  return {
    transfer: `返った${count}個を、今のカードのスタンプとして1回だけ移します。`,
    use: '旧カードの決まりで、保存されている旧特典を1つ使います。店員の暗証番号が要ります。',
  }
}

/** 選べない時の理由。 */
export const LEGACY_NO_TRANSFERABLE = '今のカードへ移せる分が残っていません。'
export const LEGACY_NO_REWARD = '返った分で使える旧特典がありません。'
export const LEGACY_TRANSFER_EXPIRED = '期限が切れているため移せません。'
export const LEGACY_USE_EXPIRED = '期限が切れているため使えません。'

/**
 * count は旧カードで共有する返却の残り、transferable は今のカードへ移せる上限（サーバーの値をそのまま使う）。
 * transferLock・useLock は権限で選べない時の理由（灰色＋理由）。
 * expiresAt は旧カードの期限。expired（サーバーの印）か、開いた時点で期限が過ぎていれば、移すも使うも初めから選べない（サーバーも期限切れの残りを0として断る）。
 */
export function LegacyCorrectionDialog({ open, friendName, count, transferable = count, expiresAt = null, expired: expiredMark = false, rewards, transferLock, useLock, busy, error, onCancel, onTransfer, onUse }: {
  open: boolean; friendName: string; count: number; transferable?: number; expiresAt?: string | null; expired?: boolean; rewards: readonly VisitStampReward[]; transferLock?: string; useLock?: string; busy: boolean; error?: string
  onCancel: () => void; onTransfer: (input: { count: number; reason: string }) => void; onUse: (input: { rewardId: string; reason: string; pin: string }) => void
}) {
  const [choice, setChoice] = useState<LegacyCorrectionChoice | ''>('')
  const [rewardId, setRewardId] = useState('')
  const [reason, setReason] = useState('')
  const [pin, setPin] = useState('')
  const fields = useFormErrors()
  const usable = rewards.filter((reward) => reward.stamps <= count)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 開いたときだけ選択と欄の印を空にする
  useEffect(() => { if (open) { setChoice(''); setRewardId(''); setReason(''); setPin(''); fields.reset() } }, [open])
  const notes = legacyChoiceNotes(transferable)
  const expired = expiredMark || (expiresAt !== null && Date.parse(expiresAt) <= Date.now())
  const transferOff = transferable < 1 || expired
  const useOff = usable.length === 0 || expired
  // 選べる使い方が1つも無い時は、理由の欄と［決める］を出さず［閉じる］だけにする（灰色の選択肢と理由は残す）。
  const nothing = (transferOff || !!transferLock) && (useOff || !!useLock)
  fields.define('choice', '返った分の使い方', () => (choice ? null : '使い方を選んでください。'), { required: true })
  fields.define('reward', '使う旧特典', () => (choice !== 'use' || rewardId ? null : '使う旧特典を選んでください。'), { required: choice === 'use' })
  fields.define('pin', '店員の暗証番号', () => (choice !== 'use' || /^\d{4}$/.test(pin) ? null : '暗証番号は4桁の数字で入れてください。'), { required: choice === 'use' })
  fields.define('reason', '理由', () => (reason.trim() ? null : '理由を入れてください。'), { required: true })
  return (
    <Dialog open={open} contentLayout="form" title="旧ルールの返却分" description={`${withHonorific(friendName)}の旧カードで、使用の取り消しで返った${count}個の扱いを選びます。どちらも1回だけです。`}
      footer={nothing ? <DialogActions><Button onClick={onCancel}>閉じる</Button></DialogActions> : undefined}
      confirmLabel="決める" busy={busy} busyLabel="処理中…" onCancel={() => { if (!busy) onCancel() }}
      confirmMissingInput={{ prefix: '決められません。', reason: requiredInputReason([
        { label: '返った分の使い方', value: choice, select: true },
        ...(choice === 'use' ? [{ label: '使う旧特典', value: rewardId, select: true }, { label: '店員の暗証番号', value: /^\d{4}$/.test(pin) ? pin : '' }] : []),
        { label: '理由', value: reason.trim() },
      ]), onPress: () => { fields.submit() } }}
      onConfirm={() => {
        if (fields.submit().length > 0) return
        if (choice === 'transfer') onTransfer({ count: transferable, reason: reason.trim() })
        else onUse({ rewardId, reason: reason.trim(), pin })
      }}>
      <div className={styles.dialogBody}>
        <CheckedField id="vs-legacy-choice" label="返った分の使い方" fields={fields} name="choice">
          <div {...fields.bind('choice')}>
            <RadioCardGroup legend="返った分の使い方" invalid={fields.invalid('choice')} aria-describedby={fields.invalid('choice') ? 'vs-legacy-choice-error' : undefined}>
              <RadioCard name="vs-legacy-choice" value="transfer" checked={choice === 'transfer'} invalid={fields.invalid('choice')} disabled={transferOff} disabledReason={expired ? LEGACY_TRANSFER_EXPIRED : transferOff ? LEGACY_NO_TRANSFERABLE : undefined} lockedReason={transferLock}
                onChange={() => { if (transferLock || transferOff) return; fields.clear('choice'); setChoice('transfer') }} title="今のカードへ移す" note={transferOff ? undefined : notes.transfer} />
              <RadioCard name="vs-legacy-choice" value="use" checked={choice === 'use'} invalid={fields.invalid('choice')} disabled={useOff} disabledReason={expired ? LEGACY_USE_EXPIRED : useOff ? LEGACY_NO_REWARD : undefined} lockedReason={useLock}
                onChange={() => { if (useLock || useOff) return; fields.clear('choice'); setChoice('use') }} title="旧特典として使う" note={notes.use} />
            </RadioCardGroup>
          </div>
        </CheckedField>
        {choice === 'use' ? (
          <>
            <CheckedField id="vs-legacy-reward" label="使う旧特典" fields={fields} name="reward"><div {...fields.bind('reward')}><SaveErrorField names={['rewardId']}>
              <Select id="vs-legacy-reward" aria-label="使う旧特典" size="full" value={rewardId} error={fields.error('reward') ?? undefined}
                onChange={(v) => { fields.clear('reward'); setRewardId(v) }}
                options={[{ value: '', label: '旧特典を選んでください' }, ...usable.map((reward) => ({ value: reward.id, label: `${reward.name}（${reward.stamps}個）` }))]} />
            </SaveErrorField></div></CheckedField>
            <CheckedField id="vs-legacy-pin" label="店員の暗証番号（4桁）" fields={fields} name="pin"><SaveErrorField names={['pin']}>
              <TextField {...checkedProps(fields, 'pin', 'vs-legacy-pin')} className={styles.pin} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" autoComplete="off" type="password" />
            </SaveErrorField></CheckedField>
          </>
        ) : null}
        {nothing ? null : <CheckedField id="vs-legacy-reason" label="理由" fields={fields} name="reason"><SaveErrorField names={['reason']}>
          <TextField {...checkedProps(fields, 'reason', 'vs-legacy-reason')} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder={LEGACY_REASON_EXAMPLE[choice || 'transfer']} />
        </SaveErrorField></CheckedField>}
        {error ? <FieldError id="vs-legacy-refused">{error}</FieldError> : null}
        {/* ［決める］のすぐ上に置く。ボタンが真ん中に並ぶ帯の横では幅が足りず切れる。 */}
        {nothing ? null : <p className={styles.muted}>{LEGACY_CORRECTION_NO_VISIT}</p>}
      </div>
    </Dialog>
  )
}
