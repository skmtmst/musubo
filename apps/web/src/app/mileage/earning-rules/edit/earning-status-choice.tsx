import RadioCard from '@/components/shared/radio-card'

/** 付与の状態を共通の選択カードで選び、閲覧・権限のロックを保つ。 */
export default function EarningStatusChoice({ selected, disabled, lockedReason, onSelect, value, title, note }: {
  selected: boolean
  disabled: boolean
  lockedReason?: string
  onSelect: () => void
  value: string
  title: string
  note: string
}) {
  return <RadioCard name="earning-initial-status" value={value} title={title} note={note}
    variant="form" height="fit" checked={selected} disabled={disabled} lockedReason={lockedReason}
    onChange={() => { if (!disabled && !lockedReason) onSelect() }} />
}
