import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { run, type AnswerReport } from './button-answers.js'
import { BUTTONS_ROOT, EXCLUSIONS_FILE, QUESTIONS_FILE, SCREENS_FILE, SOURCES_FILE, type ButtonAnswer } from './button-catalog.js'
import type { ButtonItem } from './button-inventory.js'

const LIST = 'apps/web/src/v8/orders/list.tsx'
const ORDERS = `${BUTTONS_ROOT}/v8-orders.json`
const list = (body: string, buttons: string): string => `
import { Button } from '@/components/shared/button'
export function OrderList({ close }: { close: () => void }) {
  const save = async () => { ${body} }
  return <main>
    ${buttons}
  </main>
}
`
const saveButton = '<Button onClick={save}>保存する</Button>'

let root = ''
const put = (path: string, text: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}
const read = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8'))
const check = (...options: string[]): AnswerReport => {
  let output = ''
  run(root, ['--json', ...options], text => { output += text })
  return JSON.parse(output)
}
const exitCode = (...options: string[]): number => run(root, options, () => undefined)
const explain = (button: ButtonItem, extra: Partial<ButtonAnswer> = {}): void => {
  const answer = { id: button.id, revision: button.revision, label: button.label, what: '注文を保存します。', ...extra }
  put(ORDERS, JSON.stringify({ sources: [{ screens: ['/orders'], buttons: [answer] }] }))
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'musubot-answers-'))
  put('apps/web/src/app/orders/page.tsx', "import { OrderList } from '@/v8/orders/list'\nexport default function Page() { return <OrderList close={() => undefined} /> }")
  put('apps/web/src/components/shared/button.tsx', 'export const Button = (props: object) => null')
  put(LIST, list('await send()', saveButton))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('ボタンの説明の置き去りを見つける', () => {
  test('新しいボタンは、場所と画面が付いてもれに出る', () => {
    const { missing, summary } = check()
    expect(missing).toMatchObject([{ file: 'v8/orders/list.tsx', line: 6, label: '保存する', routes: ['/orders'] }])
    expect(summary).toMatchObject({ total: 1, explained: 0, missing: 1 })
  })

  test('説明を足すと、もれから消える', () => {
    const [button] = check().missing
    explain(button, { what: '' })
    expect(check().summary.missing).toBe(1)
    explain(button)
    expect(check().summary).toMatchObject({ explained: 1, missing: 0, review: 0 })
  })

  test('説明しない物に入れると、数だけになる', () => {
    const [button] = check().missing
    put(EXCLUSIONS_FILE, JSON.stringify({ [button.id]: '部品の土台' }))
    expect(check().summary).toMatchObject({ missing: 0, excluded: 1 })
  })

  test('行が動いたり字下げが変わっただけでは、見直しに出ない', () => {
    explain(check().missing[0])
    put(LIST, '\n\n// 並びの説明\n' + list('\n    await send()\n', '<Button\n      onClick={save}\n    >\n      保存する\n    </Button>'))
    expect(check().summary).toMatchObject({ explained: 1, missing: 0, review: 0 })
  })

  test.each([
    ['名前で渡す', saveButton],
    ['呼ぶだけの関数で渡す', '<Button onClick={() => void save()}>保存する</Button>'],
  ])('呼び先の関数の中身が変わると、見直しに出る（%s）', (_, button) => {
    put(LIST, list('await send()', button))
    explain(check().missing[0])
    put(LIST, list('await sendToCustomers()', button))
    const { review, summary } = check()
    expect(summary).toMatchObject({ explained: 0, missing: 0, review: 1 })
    expect(review[0].answer.what).toBe('注文を保存します。')
  })

  test('同じ名前でも、外から受け取った関数なら、別の関数の変更で見直しにしない', () => {
    const source = (body: string): string => `const close = () => { ${body} }\n` + list('', '<Button onClick={close}>閉じる</Button>')
    put(LIST, source('first()'))
    explain(check().missing[0])
    put(LIST, source('second()'))
    expect(check().summary).toMatchObject({ explained: 1, review: 0 })
  })

  test('同じ文字のボタンは1つの説明にまとめ、どれか1つの変更でも見直しに出す', () => {
    const second = (variant: string): string => `${saveButton}<Button variant="${variant}" onClick={close}>保存する</Button>`
    put(LIST, list('', second('text')))
    const { missing } = check()
    expect(missing).toHaveLength(1)
    explain(missing[0])
    put(LIST, list('', second('danger')))
    expect(check().summary.review).toBe(1)
  })

  test('消えたボタンの説明は「使われていない」に出て、--sync で片付く', () => {
    explain(check().missing[0])
    put(LIST, list('', '<p>保存は自動です</p><Button onClick={close}>閉じる</Button>'))
    expect(check().unused).toMatchObject([{ label: '保存する' }])
    check('--sync')
    expect(check().summary).toMatchObject({ unused: 0, missing: 1 })
    expect(existsSync(join(root, ORDERS))).toBe(false)
  })

  test('--sync は画面の一覧と対応表を直し、説明文と revision は変えない', () => {
    const [button] = check().missing
    explain(button, { revision: '00000000' })
    put('apps/web/src/app/(shop)/archive/page.tsx', "export { OrderList as default } from '@/v8/orders/list'")
    put('apps/web/src/app/ops/orders/page.tsx', "export { OrderList as default } from '@/v8/orders/list'")
    check('--sync')
    expect(read(ORDERS)).toEqual({ sources: [{ screens: ['/archive', '/orders'], buttons: [{ id: button.id, revision: '00000000', label: '保存する', what: '注文を保存します。' }] }] })
    expect(read(SCREENS_FILE)).toEqual({ '*': [], '/archive': ['v8-orders'], '/orders': ['v8-orders'] })
    expect(read(SOURCES_FILE)).toEqual({ 'v8-orders': ['v8/orders/list.tsx'] })
    expect(check('--sync')).toMatchObject({ synced: [], summary: { review: 1 } })
  })

  test('たくさんの画面で使う物は、どの画面にもある物として置く', () => {
    explain(check().missing[0])
    for (let index = 0; index < 60; index++) put(`apps/web/src/app/copy-${index}/page.tsx`, "export { OrderList as default } from '@/v8/orders/list'")
    check('--sync')
    expect(read(ORDERS).sources[0].screens).toBe('*')
    expect(read(SCREENS_FILE)).toEqual({ '*': ['v8-orders'] })
  })

  test('外枠と「ページが見つかりません」のボタンは、どの画面にも出る物として集める', () => {
    put('apps/web/src/app/layout.tsx', "import { Shell } from '@/components/app-shell'\nexport default function Layout() { return <Shell /> }")
    put('apps/web/src/app/not-found.tsx', 'export default function NotFound() { return <a href="/">ホームへ戻る</a> }')
    put('apps/web/src/components/app-shell.tsx', "import { OrderList } from '@/v8/orders/list'\nexport const Shell = () => <><OrderList close={() => undefined} /><button onClick={logout}>ログアウト</button></>")
    // 一覧は注文の画面からも外枠からも届く。
    const places = check().missing.map(button => [button.label, button.routes])
    expect(places).toEqual([['ホームへ戻る', ['*']], ['ログアウト', ['*']], ['保存する', ['*']]])

    explain(check().missing.find(button => button.label === '保存する')!)
    check('--sync')
    expect(read(ORDERS).sources[0].screens).toBe('*')
    expect(read(SCREENS_FILE)).toEqual({ '*': ['v8-orders'] })
  })

  test('途中のフォルダの外枠のボタンは、その下の画面だけに出る', () => {
    put('apps/web/src/app/shop/layout.tsx', 'export default function Layout() { return <button onClick={open}>お店を選ぶ</button> }')
    put('apps/web/src/app/shop/menu/page.tsx', 'export default function Page() { return null }')
    expect(check().missing.find(button => button.label === 'お店を選ぶ')?.routes).toEqual(['/shop/menu'])
  })

  test('外枠が読み込む運営用の部品は、お店の画面から使う物だけを集める', () => {
    put('apps/web/src/app/layout.tsx', "import { OpsShell } from '@/components/ops/shell'\nimport { ProxyBar } from '@/components/ops/proxy-bar'\nexport default function Layout() { return <><OpsShell /><ProxyBar /></> }")
    put('apps/web/src/components/ops/shell.tsx', "import { OpsMenu } from '@/v8/ops/menu'\nimport { OpsCard } from '@/components/shared/ops-card'\nexport const OpsShell = () => <><OpsMenu /><OpsCard /></>")
    put('apps/web/src/v8/ops/menu.tsx', 'export const OpsMenu = () => <button onClick={open}>契約先の一覧</button>')
    put('apps/web/src/components/shared/ops-card.tsx', 'export const OpsCard = () => <button onClick={open}>運営の操作</button>')
    put('apps/web/src/components/ops/proxy-bar.tsx', 'export const ProxyBar = () => <button onClick={end}>代理ログインを終える</button>')
    put('apps/web/src/app/ops/page.tsx', "export { OpsShell as default } from '@/components/ops/shell'")
    put('apps/web/src/app/phone/page.tsx', "export { ProxyBar as default } from '@/components/ops/proxy-bar'")
    expect(check().missing.map(button => [button.label, button.routes])).toEqual([['代理ログインを終える', ['*']], ['保存する', ['/orders']]])
  })

  test('回答に書いた文字が画面から無くなった質問を、見直しに出す', () => {
    explain(check().missing[0])
    put(QUESTIONS_FILE, JSON.stringify([{ id: 'orders-01', feature: '注文', question: '保存したい', alternatives: [], answer: '「保存する」を押します。', labels: ['保存する'], href: '/orders' }]))
    expect(check()).toMatchObject({ summary: { questions: 1, questionReview: 0 } })
    put(LIST, list('', '<Button onClick={save}>記録する</Button>'))
    expect(check().questionReview).toEqual([{ id: 'orders-01', question: '保存したい', missingLabels: ['保存する'] }])
  })

  test('もれか見直しがあっても、1で終わるのは --strict の時だけ', () => {
    expect([exitCode(), exitCode('--strict')]).toEqual([0, 1])
    const [button] = check().missing
    explain(button, { revision: '00000000' })
    expect([exitCode(), exitCode('--strict')]).toEqual([0, 1])
    explain(button)
    expect([exitCode(), exitCode('--strict')]).toEqual([0, 0])
  })

  test('コードを読めない場所では、説明を消さずに止まる', () => {
    explain(check().missing[0])
    rmSync(join(root, 'apps/web/src/app/orders/page.tsx'))
    expect(() => check('--sync')).toThrow('リポジトリの一番上')
    expect(existsSync(join(root, ORDERS))).toBe(true)
  })
})
