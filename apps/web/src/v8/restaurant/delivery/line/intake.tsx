import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { describeApiFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import Dialog from '@/components/shared/dialog'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import Select from '@/components/shared/select'
import { useAccount } from '@/contexts/account-context'
import { lineDeliveryApi } from '@/lib/api/helpers/line-delivery'
import type { LineIntake } from '@/lib/restaurant-delivery-api'
import { formatClock } from '../format'
import styles from './line.module.css'

const WORDS: Record<LineIntake['status'], string> = { open: '受け付け中', busy: '混雑中', paused: 'お休み中' }
const BUSY = [10, 20, 30].map((value) => ({ value: String(value), label: `+${value}分` }))
const PAUSE = [...[15, 30, 60].map((value) => ({ value: String(value), label: `${value}分` })), { value: 'tomorrow', label: 'あすまで' }]

/** いまの受け付けの状態。押すと、3つの中から変えられる。 */
export function IntakeStatus({ intake, lockedReason, onChanged }: { intake: LineIntake; lockedReason?: string; onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  const note = intake.status === 'open' ? '' : intake.until ? `${formatClock(intake.until)} まで` : 'あすまで'
  return <>
    <Button lockedReason={lockedReason} aria-haspopup="dialog" onClick={() => setOpen(true)}><span className={styles.dot} data-status={intake.status} aria-hidden="true" />{WORDS[intake.status]}{note ? `（${note}）` : ''}<ChevronDown size={16} aria-hidden="true" /></Button>
    {open ? <IntakeDialog intake={intake} onClose={() => setOpen(false)} onChanged={() => { setOpen(false); onChanged() }} /> : null}
  </>
}

function IntakeDialog({ intake, onClose, onChanged }: { intake: LineIntake; onClose: () => void; onChanged: () => void }) {
  const { selectedAccountId } = useAccount()
  const [status, setStatus] = useState(intake.status)
  const [busyMinutes, setBusyMinutes] = useState('10')
  const [pause, setPause] = useState('30')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const errors = useSaveFormErrors()
  const save = async () => {
    if (!selectedAccountId) return
    setBusy(true); setError('')
    try { await lineDeliveryApi.intake(selectedAccountId, { status, minutes: status === 'busy' ? Number(busyMinutes) : status === 'paused' && pause !== 'tomorrow' ? Number(pause) : null }); onChanged() } catch (cause) { if (!errors.capture(cause)) setError(describeApiFailure(cause, '変更')); setBusy(false) }
  }
  return <SaveErrorScope errors={errors}><Dialog open title="受け付けの状態" designWidth={480} cancelLabel="閉じる" confirmLabel="変更する" busy={busy} error={error || undefined} onCancel={onClose} onConfirm={() => void save()}>
    <div className={styles.stack}>
      <RadioCardGroup legend="受け付けの状態" className={styles.stack}>
        <RadioCard name="intake" value="open" height="fit" checked={status === 'open'} onChange={() => setStatus('open')} title="受け付け中" note="新しい注文を受けます" />
        <RadioCard name="intake" value="busy" height="fit" checked={status === 'busy'} onChange={() => setStatus('busy')} title="混雑中" note="1時間、新しい注文の準備の時間をのばします" />
        <RadioCard name="intake" value="paused" height="fit" checked={status === 'paused'} onChange={() => setStatus('paused')} title="お休み中" note="新しい注文を止めます。受けた注文は、そのまま進みます" />
      </RadioCardGroup>
      {status === 'busy' ? <Select aria-label="のばす時間" label="のばす時間" value={busyMinutes} onChange={setBusyMinutes} options={BUSY} /> : null}
      {status === 'paused' ? <Select aria-label="休む時間" label="休む時間" value={pause} onChange={setPause} options={PAUSE} /> : null}
    </div>
  </Dialog></SaveErrorScope>
}
