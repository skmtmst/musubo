'use client'

import { Send } from 'lucide-react'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import TestPeopleChoice, { TEST_SEND_NOTE, testSendLabel } from './test-people'
import { useTestPeople } from './use-test-people'

/** 保存した配信の試し送り。相手を見せてから、選んだ人にだけ送る。 */
export default function TestSendWindow({ open, accountId, messageCount, busy, onCancel, onSend }: { open: boolean; accountId: string | null; messageCount: number; busy: boolean; onCancel: () => void; onSend: (recipientIds: string[]) => Promise<void> }) {
  const testPeople = useTestPeople(accountId, open)
  const label = testSendLabel(testPeople)
  return <ConfirmDialog open={open} title="テストを送る" description={TEST_SEND_NOTE} titleIcon={<Send size={20} />} confirmIcon={<Send size={16} />}
    cancelLabel="キャンセル" confirmLabel={label} busy={busy} busyLabel="送信中…" onCancel={onCancel}
    confirmDisabled={testPeople.chosen.length === 0} confirmDisabledReason="送る人を選んでください"
    onConfirm={testPeople.state === 'ready' && testPeople.people.length > 0 ? async () => { await onSend(testPeople.chosen); testPeople.remember() } : undefined}>
    <div className="w-full space-y-3"><OperationTargetSummary accounts={[{ id: accountId ?? '' }]} />
    <TestPeopleChoice accountId={accountId} testPeople={testPeople} messageCount={messageCount} busy={busy} /></div>
  </ConfirmDialog>
}
