import { Check, CircleCheck } from 'lucide-react'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import Checkbox from '@/components/shared/checkbox'
import Notice from '@/components/shared/notice'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import {
  PRECHECK_CHOICES, PRECHECK_RESULT, PRECHECK_TITLES, precheckNote, precheckVisible,
  type PrecheckAnswers, type PrecheckAt, type PrecheckKey,
} from './precheck'
import styles from './register.module.css'

/*
 * ①事前確認の描画だけ。状態は持たず、register.tsx から受け取って出す。
 * 1ページに質問を上から積み、答えると次の質問が下に出る。答え終えた質問も残り、その場で選び直せる。
 */
export default function Step1Precheck({
  draftRestored, onCloseDraftNotice, precheckAt, precheck, onAnswer, acks, onToggleAck,
}: {
  draftRestored: boolean
  onCloseDraftNotice: () => void
  precheckAt: PrecheckAt
  precheck: PrecheckAnswers
  onAnswer: (key: PrecheckKey, value: string) => void
  acks: Record<string, boolean>
  onToggleAck: (key: string, next: boolean) => void
}) {
  const visible = precheckVisible(precheckAt, precheck)
  return (
    <div className={styles.precheckColumn} data-precheck-column="">
      {draftRestored && (
        <Notice tone="info" message="保存した入力があります。事前確認から始めます。チャネルシークレットは入れ直してください。" onClose={onCloseDraftNotice} />
      )}
      {visible.map((key, index) => {
        const note = precheckNote(key, precheck)
        const acknowledgment = note?.ack
        const title = PRECHECK_TITLES[key]
        const current = key === precheckAt
        return (
          <Card key={key} layout="vertical" contentPadding="var(--tpl-htn7-pre-card-pad)" gap="var(--tpl-htn-panel-gap)" className={index ? styles.precheckReveal : undefined} aria-label={title}>
            <p className={styles.precheckQuestionNumber}>
              {!current && <CircleCheck className={styles.precheckMark} size={16} aria-hidden="true" />}
              質問 {index + 1}
            </p>
            <h2 data-step-heading={current ? '' : undefined} tabIndex={-1} className={styles.precheckQuestionTitle}>{title}</h2>
            <RadioCardGroup legend={title} columns={key === 'q5' ? 3 : 2} className={styles.precheckChoices}>
              {PRECHECK_CHOICES[key].map((choice) => (
                <RadioCard
                  key={choice.value} name={`precheck-${key}`} value={choice.value}
                  title={choice.title} height="fit"
                  checked={precheck[key] === choice.value}
                  onChange={() => onAnswer(key, choice.value)}
                  onClick={precheck[key] === choice.value ? () => onAnswer(key, choice.value) : undefined}
                />
              ))}
            </RadioCardGroup>
            {note && (
              <Card surface="muted" corner="control"
                layout={acknowledgment ? 'vertical' : 'horizontal'}
                className={acknowledgment ? styles.precheckVerifiedNote : styles.precheckCreateNote}
                contentPadding="var(--tpl-htn7-pre-note-pad) var(--tpl-htn7-pre-note-pad)"
                gap={acknowledgment ? 'var(--space-8)' : 'var(--tpl-htn-panel-gap)'}>
                <p className={styles.precheckNoteBody}>{note.body}</p>
                {acknowledgment && (
                  <SaveErrorField names={[acknowledgment.key]}>
                    <Checkbox checked={Boolean(acks[acknowledgment.key])} onCheckedChange={(next) => onToggleAck(acknowledgment.key, next)}>{acknowledgment.label}</Checkbox>
                  </SaveErrorField>
                )}
                {note.link && (
                  <Button variant={acknowledgment ? 'text' : 'secondary'} size={acknowledgment ? 'inline' : 'compact'}
                    className={acknowledgment ? styles.precheckVerifyLink : styles.precheckCreateLink}
                    textTone={acknowledgment ? 'accent' : undefined} external={note.link.external} href={note.link.href}>
                    {note.link.label}
                  </Button>
                )}
              </Card>
            )}
          </Card>
        )
      })}
      {precheckAt === 'done' && (
        <Card layout="vertical" surface="muted" contentPadding="var(--tpl-htn7-pre-card-pad)" gap="var(--tpl-htn-panel-gap)" className={styles.precheckReveal} aria-label="つなぐ前に知っておくこと">
          <h2 data-step-heading tabIndex={-1} className={styles.precheckQuestionTitle}>つなぐ前に知っておくこと</h2>
          {PRECHECK_RESULT.map((item) => (
            <div key={item} className={styles.precheckResultItem}>
              <Check className={styles.precheckMark} size={16} aria-hidden="true" />
              <p className={styles.precheckNoteBody}>{item}</p>
            </div>
          ))}
        </Card>
      )}
    </div>
  )
}
