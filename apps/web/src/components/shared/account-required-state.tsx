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

/**
 * hasAccounts だけを渡すと一覧などの空の表示。
 * card を渡すと、画面の代わりに出す白いカード（題・説明・操作1つ）で、店（LINE公式アカウント）を選ぶ・切り替える案内を出す
 * （店舗未選択の門と、友だちの所属店と選んでいる店がちがう時の友だち詳細で同じ形）。
 */
export default function AccountRequiredState(props: { hasAccounts: boolean; icon?: ReactNode } | { card: { title: string; description: string; action: ReactNode } }) {
  if ('card' in props) {
    const { title, description, action } = props.card
    return (
      <section data-design="Empty" className="rounded-card border border-hairline bg-canvas px-6 py-16 text-center shadow-card-surface">
        <h1 className="text-xl font-bold text-ink">{title}</h1>
        <p className="mt-2 text-sm text-ink-secondary">{description}</p>
        <div className="mt-6">{action}</div>
      </section>
    )
  }
  const copy = props.hasAccounts ? ACCOUNT_REQUIRED_COPY.unselected : ACCOUNT_REQUIRED_COPY.unregistered
  return <ListState kind="empty" icon={props.icon} title={copy.title} description={copy.description} />
}
