'use client'

import Avatar from '@/components/shared/avatar'
import Button from '@/components/shared/button'
import CheckCard from '@/components/shared/check-card'
import Notice from '@/components/shared/notice'
import { formatNumber } from '@/lib/format'
import type { TestPeople, TestPerson } from './use-test-people'

export const TEST_SEND_NOTE = '選んだ人のLINEにだけ届きます。お客さまには届きません。'

/** 送るボタンの文字。押す前に、何人に届くかが分かるようにする。 */
export function testSendLabel({ people, chosen }: Pick<TestPeople, 'people' | 'chosen'>) {
  if (chosen.length === 1 && people.some((person) => person.self && person.id === chosen[0])) return '自分に送る'
  return chosen.length ? `${formatNumber(chosen.length)}人に送る` : '送る'
}

/** 試し送りの相手を選ぶ。最初は自分だけ。ほかの人には、選んだ時だけ届く。 */
export default function TestPeopleChoice({ testPeople, messageCount, busy = false }: { testPeople: TestPeople; messageCount: number; busy?: boolean }) {
  const { state, people, chosen, toggle, reload } = testPeople
  const settings = '/staff?guide=test'
  if (state === 'error') return <Notice tone="danger" action={<Button size="compact" onClick={reload}>もう一度読み込む</Button>}>テスト送信先を読み込めませんでした。</Notice>
  if (state !== 'ready') return <p role="status" className="text-sm text-ink-faint">読み込んでいます…</p>
  if (people.length === 0) return <Notice tone="info" action={<Button size="compact" href={settings}>自分を登録する</Button>}>テスト送信先がまだ登録されていません。ユーザー管理で、自分を登録してください。</Notice>
  const mine = people.filter((person) => person.self)
  const others = people.filter((person) => !person.self)
  const card = (person: TestPerson) => <li key={person.id}><CheckCard size="row" checked={chosen.includes(person.id)} disabled={busy} onChange={() => toggle(person.id)}
    title={<span className="flex min-w-0 items-center gap-2"><Avatar name={person.displayName} src={person.pictureUrl} size={32} /><span className="truncate">{person.displayName}</span>{person.self ? <span className="text-xs text-ink-faint">自分</span> : null}</span>} /></li>
  return <div className="w-full space-y-3">
    {mine.length ? <ul className="w-full">{mine.map(card)}</ul> : <Notice tone="info" action={<Button size="compact" href={settings}>自分を登録する</Button>}>どれが自分のLINEか、まだ分かりません。ユーザー管理で自分を登録すると、次から先に選んでおきます。</Notice>}
    {others.length ? <section className="w-full">
      {mine.length ? <h4 className="mb-2 text-xs text-ink-secondary">ほかの登録した人（選んだ時だけ届きます）</h4> : null}
      <ul className="w-full space-y-2">{others.map(card)}</ul>
    </section> : null}
    <p className="text-xs text-ink-faint">今月の送信枠を{formatNumber(chosen.length * messageCount)}通使います。<Button variant="text" size="compact" href={settings}>テスト送信先を変える</Button></p>
  </div>
}
