import type { ComponentProps } from 'react'
import BulkRunDialog from '@/components/friends/bulk-run-dialog'
import { useBulkRunner } from '@/components/shared/bulk-runner'

/** 友だちの一括操作の窓を単体で描く試験用。一覧が持つまとめて操作の流れを、渡した対象と店で作って渡す。 */
export default function BulkRunDialogWithRunner(props: Omit<ComponentProps<typeof BulkRunDialog>, 'runner'>) {
  const runner = useBulkRunner<string>({ getId: id => id, live: props.friendIds, scope: props.accountId ?? '', allowed: true })
  return <BulkRunDialog {...props} runner={runner} />
}
