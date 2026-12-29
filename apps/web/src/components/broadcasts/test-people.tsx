'use client'

import { withHonorific } from '@line-crm/shared'
import Avatar from '@/components/shared/avatar'
import Button from '@/components/shared/button'
import CheckCard from '@/components/shared/check-card'
import Notice from '@/components/shared/notice'
import { formatNumber } from '@/lib/format'
import { TEST_SEND_MAX } from './use-test-people'
import type { TestPeople, TestPerson } from './use-test-people'

export const TEST_SEND_NOTE = '選んだ人のLINEにだけ届きます。お客さまには届きません。'

/** 送るボタンの文字。押す前に、何人に届くかが分かるようにする。 */
export function testSendLabel({ people, chosen }: Pick<TestPeople, 'people' | 'chosen'>) {
  if (chosen.length === 1 && people.some((person) => person.self && person.id === chosen[0])) return '自分に送る'
  return chosen.length ? `${formatNumber(chosen.length)}人に送る` : '送る'
}

/** 試し送りの相手を選ぶ。最初は自分だけ。ほかの人には、選んだ時だけ届く。 */
export default function TestPeopleChoice({ testPeople, messageCount, busy = false }: { testPeople: TestPeople; messageCount: number; busy?: boolean }) {
  const { state, people, chosen, unreachable, toggle, reload, canRegister } = testPeople
  const settings = '/staff?guide=test'
  const register = canRegister ? <Button size="compact" href={settings}>自分を登録する</Button> : undefined
  const full = chosen.length >= TEST_SEND_MAX
  if (state === 'error') return <Notice tone="danger" action={<Button size="compact" onClick={reload}>もう一度読み込む</Button>}>テスト送信先を読み込めませんでした。</Notice>
  if (state !== 'ready') return <p role="status" className="text-sm text-ink-faint">読み込んでいます…</p>
  const blocked = unreachable.length ? <Notice tone="warn">{`${unreachable.map((name) => withHonorific(name)).join('、')}には、LINEをブロックしているため届きません。`}</Notice> : null
  if (people.length === 0 && blocked) return blocked
  if (people.length === 0) return <Notice tone="info" action={register}>{canRegister ? 'テスト送信先がまだ登録されていません。ユーザー管理で、自分を登録してください。' : 'テスト送信先がまだ登録されていません。オーナーか管理者に、ユーザー管理での登録を頼んでください。'}</Notice>
  const mine = people.filter((person) => person.self)
  const others = people.filter((person) => !person.self)
  const card = (person: TestPerson) => <li key={person.id}><CheckCard size="row" checked={chosen.includes(person.id)} disabled={busy || (full && !chosen.includes(person.id))} onChange={() => toggle(person.id)}
    title={<span className="flex min-w-0 items-center gap-2"><Avatar name={person.displayName} src={person.pictureUrl} size={32} /><span className="truncate">{person.displayName}</span>{person.self ? <span className="text-xs text-ink-faint">自分</span> : null}</span>} /></li>
  return <div className="w-full space-y-3">
    {mine.length ? <ul className="w-full">{mine.map(card)}</ul> : <Notice tone="info" action={register}>{canRegister ? 'どれが自分のLINEか、まだ分かりません。ユーザー管理で自分を登録すると、次から先に選んでおきます。' : 'どれが自分のLINEか、まだ分かりません。オーナーか管理者がユーザー管理で登録すると、次から先に選んでおきます。'}</Notice>}
    {blocked}
    {others.length ? <section className="w-full">
      {mine.length ? <h4 className="mb-2 text-xs text-ink-secondary">ほかの登録した人（選んだ時だけ届きます）</h4> : null}
      <ul className="w-full space-y-2">{others.map(card)}</ul>
    </section> : null}
    <p className="text-xs text-ink-faint">今月の送信枠を{formatNumber(chosen.length * messageCount)}通使います。{full ? `1回に送れるのは${formatNumber(TEST_SEND_MAX)}人までです。` : ''}{canRegister ? <Button variant="text" size="compact" href={settings}>テスト送信先を変更する</Button> : null}</p>
  </div>
}
