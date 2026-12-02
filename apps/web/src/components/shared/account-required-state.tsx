import type { ReactNode } from 'react'
import ListState from './list-state'

/*
 * アカウント未選択と未登録を区別する。
 * 空の表示の既定の説明（「条件を変えるか、新しく作成してください。」）は店を選ぶ案内に合わないので、
 * ここで店を選ぶ・登録する案内に合う説明を渡す（ほかの空の表示の既定は変えない）。
 */
export const ACCOUNT_REQUIRED_COPY = {
  unselected: { title: '上のバーでLINE公式アカウントを選んでください', description: '選んだアカウントの内容をここに出します。' },
  unregistered: { title: 'LINE公式アカウントが登録されていません', description: 'LINE公式アカウントを登録すると使えます。' },
} as const

export default function AccountRequiredState({ hasAccounts, icon }: { hasAccounts: boolean; icon?: ReactNode }) {
  const copy = hasAccounts ? ACCOUNT_REQUIRED_COPY.unselected : ACCOUNT_REQUIRED_COPY.unregistered
  return <ListState kind="empty" icon={icon} title={copy.title} description={copy.description} />
}
