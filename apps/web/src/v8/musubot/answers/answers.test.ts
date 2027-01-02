import { describe, expect, it } from 'vitest'
import type { ButtonAnswer, QuestionAnswer } from './answer-types'
import { findNamedButtons, findPressedButton } from './button-match'
import buttonScreens from './data/button-screens.json'
import questions from './data/questions.json'
import { AnswerFinder } from './finder'
import { loadScreenButtons } from './library'
import { featureOfScreen, leadsElsewhere } from './screen-feature'
import { answersAbout, selectReply } from './select-reply'
import { TOPICS } from './topics'

const rows = questions as QuestionAnswer[]
const finder = new AnswerFinder(rows)
const button = (label: string, place: string, extra: Partial<ButtonAnswer> = {}): ButtonAnswer => ({ id: `${label}:${place}`, revision: '0', label, place, what: `${place}の${label}の説明`, ...extra })

describe('用意した回答', () => {
  it('番号が重ならず、空の質問や回答が無い', () => {
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length)
    expect(rows.filter((row) => !row.question.trim() || !row.answer.trim())).toEqual([])
  })

  it('案内先は、管理画面の中の道だけ', () => {
    expect(rows.filter((row) => row.href !== undefined && !/^\/(?!\/)/.test(row.href)).map((row) => row.id)).toEqual([])
  })

  it('用意した質問をそのまま聞くと、その回答がほぼ必ず一番に出る', () => {
    const missed = rows.filter((row) => finder.find(row.question, row.feature, null, 1)[0]?.answer.id !== row.id)
    expect(missed.length / rows.length).toBeLessThan(0.03)
  })

  it('同じ言葉の時と、はっきり近い時は言い切り、似た答えが並ぶ時は候補を見せる', () => {
    const [row] = rows
    const ask = (question: string) => selectReply(question, { finder, buttons: [], feature: null })
    expect(ask(row.question).type).toBe('answer')
    expect(ask(`${row.question}けど、やり方を忘れた`)).toMatchObject({ type: 'answer', answer: { item: { id: row.id } } })
    const reply = ask('メニューを変えたい')
    if (reply.type !== 'choose') throw new Error('言い切っています')
    expect(reply.candidates).toHaveLength(3)
  })

  it('どの答えも、話のまとまりのどれか1つに入る', () => {
    expect([...new Set(rows.map((row) => row.feature))].filter((feature) => TOPICS.filter((topic) => topic.features.includes(feature)).length !== 1)).toEqual([])
  })

  it('話を選んだ後は、その話の答えだけを、もう見せた物を除いて近い順に出す', () => {
    const topic = TOPICS.find(({ features }) => features.includes('自分の勤務'))!
    const answers = answersAbout(topic, 'あさって歯医者だから午後だけ抜けたい', { finder, feature: null }, [{ kind: 'question', item: rows[0] }])
    expect(answers).toHaveLength(5)
    expect(answers.every((answer) => answer.kind === 'question' && topic.features.includes(answer.item.feature))).toBe(true)
  })

  it('店の型で使わない画面の答えは、後ろへ回す', () => {
    const first = (style: 'restaurant' | 'salon' | null) => finder.find('予約の時間を変えたい', null, style)[0].answer.feature
    expect(first('restaurant')).toBe('予約台帳')
    expect(first('salon')).toBe('予約管理')
  })

  it('画面の機能の質問に「AIに頼む」と答えない。AIの話は、AIのことを聞かれた時だけ', () => {
    const aboutAi = /AI|Claude|ChatGPT|MCP/
    const sendsToAi = rows.filter((row) => /AIに(?:頼|聞|相談)|(?:Claude|ChatGPT|クロード|チャットGPT)(?:に|で|を)/.test(row.answer) && !aboutAi.test(row.question))
    expect(sendsToAi.map((row) => row.id)).toEqual([])
  })

  it('別の画面にも通じる言葉では言い切らず、関係のある画面の質問を先に見せる', () => {
    const ask = (question: string, feature: string | null) => selectReply(question, { finder, buttons: [], feature })
    const reply = ask('予約を取り消したい', 'ダッシュボード')
    if (reply.type !== 'choose') throw new Error('言い切っています')
    expect(reply.candidates.slice(0, 2).map((candidate) => candidate.kind === 'question' && candidate.item.feature).sort()).toEqual(['予約台帳', '予約管理'].sort())
    const onLedger = ask('予約を取り消したい', '予約台帳')
    expect(onLedger.type === 'answer' && onLedger.answer.kind === 'question' && onLedger.answer.item.id).toBe('restaurant-reservations-03')
    expect(ask('クーポンを作りたい', 'ダッシュボード').type).toBe('answer')
    expect(ask('出てこない', 'タグ').type).toBe('choose')
  })

  it('管理画面と関係の無い質問には、答えを作らない', () => {
    for (const question of ['あしたの天気', 'おすすめの映画', 'ぬぬぬ']) {
      expect(selectReply(question, { finder, buttons: [], feature: null }).type, question).not.toBe('answer')
    }
  })

  it('何の話か分からない文には答えを言い切らず、話を選んでもらう。話の分かる文はそのまま答える', () => {
    const ask = (question: string, feature: string | null = null) => selectReply(question, { finder, buttons: [], feature, style: 'restaurant' }).type
    for (const question of ['あれがちょっと', 'なんかうまくいかない', 'なんかうまくできない', 'それがだめで', 'ちょっといいですか', 'これどうするの', 'なんか変', '困ったな', 'さっきのやつ']) {
      for (const feature of [null, 'メニュー管理', '友だち']) expect(ask(question, feature), question).toBe('none')
    }
    for (const question of ['タグがうまくいかない', '予約がなんか変', 'クーポンができない', '保存がうまくいかない', '動かない', '消えた', 'ていし', 'カットカラー']) expect(ask(question), question).not.toBe('none')
    expect(ask('助けて')).toBe('answer')
    expect(ask('いつもと違う')).toBe('answer')
  })

  it('用意した質問と言いかえは、どれも話を選ぶ聞き返しに落ちない', () => {
    const lost = rows.flatMap((row) => [row.question, ...row.alternatives].filter((question) => selectReply(question, { finder, buttons: [], feature: row.feature }).type === 'none'))
    expect(lost).toEqual([])
  })

  it('いまの画面の名前が分かる', () => {
    expect(featureOfScreen(rows, '/broadcasts')).toBe('一斉配信')
    expect(featureOfScreen(rows, '/broadcasts/new')).toBe('一斉配信')
    expect(featureOfScreen(rows, '/no-such-screen')).toBeNull()
  })

  it('同じ画面の別のタブへも案内し、もう開いているタブへは案内しない', () => {
    const row = { ...rows[0], href: '/booking/menus?tab=rules' }
    expect(leadsElsewhere(row, '/booking/menus', '?tab=staff')).toBe(true)
    expect(leadsElsewhere(row, '/booking/menus', '?tab=rules')).toBe(false)
    expect(leadsElsewhere({ ...row, href: '/booking/menus' }, '/booking/menus', '?tab=staff')).toBe(false)
  })
})

describe('画面のボタンの説明', () => {
  const list = [
    button('キャンセル', '配信を削除する窓'),
    button('キャンセル', 'タグを作る窓'),
    button('〇件を選択中', '一覧'),
    button('〇（友だちの名前）', '友だちの一覧'),
    button('（印）＋の印', '席の数', { alias: '作成する数を増やす' }),
  ]

  it('囲んでいる窓の題で、同じ文字のボタンを見分ける', () => {
    expect(findPressedButton(list, 'キャンセル', ['タグを作る'])).toMatchObject({ sure: true, buttons: [{ place: 'タグを作る窓' }] })
  })

  it('件数や名前が何であっても見つける。名前だけの説明は、別のボタンに使わない', () => {
    expect(findPressedButton(list, '12件を選択中')).toMatchObject({ sure: true, buttons: [{ place: '一覧' }] })
    expect(findPressedButton(list, '山田太郎').buttons).toEqual([])
  })

  it('画面の文字が説明の文字と違っても見つける', () => {
    expect(findPressedButton(list, '作成する数を増やす').buttons[0].place).toBe('席の数')
  })

  it('業種などで文字が替わるボタンは、並べたどの文字でも見つける', () => {
    const swapped = [button('予約を入れる／面談を入れる', '右上'), button('特典〇／有効期限〇（〇は今の内容）', '設定の一覧')]
    expect(findPressedButton(swapped, '面談を入れる')).toMatchObject({ sure: true, buttons: [{ place: '右上' }] })
    expect(findPressedButton(swapped, '有効期限期限なし').buttons).toMatchObject([{ place: '設定の一覧' }])
  })

  it('名前が入る所ばかりで一致した時は、言い切らない', () => {
    const loose = [button('〇を開く', '友だちの一覧')]
    expect(findPressedButton(loose, '年末年始の営業のお知らせを開く')).toMatchObject({ sure: false, buttons: [{ place: '友だちの一覧' }] })
  })

  it('同じ文字で説明の無いボタンが画面にある時は、言い切らない', () => {
    const filter = [button('未対応', '友だちの一覧')]
    expect(findPressedButton(filter, '未対応').sure).toBe(true)
    expect(findPressedButton(filter, '未対応', [], [{ label: '未対応', screens: ['/'] }]).sure).toBe(false)
  })

  it('押せない・出ない理由を聞かれた時は、ボタンの働きの説明で答えない', () => {
    const send = [button('送る', '一斉配信')]
    expect(findNamedButtons(send, '送るボタンは何？')).toHaveLength(1)
    expect(findNamedButtons(send, '送るボタンの意味がわからない。何？')).toHaveLength(1)
    for (const trouble of ['送るボタンがグレーで押せない', '「送る」を押してしまった。どうなる？', '「送る」を押したのに何も起きない', '「送る」を押したら、どうやって戻したらいい？']) {
      expect(findNamedButtons(send, trouble), trouble).toEqual([])
    }
  })

  it('聞かれた文の中のボタンの名前を拾い、同じ名前が別の場所にもある時は聞き返す', () => {
    expect(findNamedButtons(list, 'キャンセルを押すとどうなる？')).toHaveLength(2)
    expect(selectReply('キャンセルを押すとどうなる？', { finder, buttons: list, feature: null }).type).toBe('choose')
  })

  it('いまの画面と、どの画面にも出るボタンの説明だけを読む', async () => {
    const { explained: buttons } = await loadScreenButtons('/broadcasts')
    expect(findPressedButton(buttons, 'かんたんに送る').buttons[0]?.what).toBeTruthy()
    const { explained: elsewhere } = await loadScreenButtons('/no-such-screen')
    expect(elsewhere.length).toBeLessThan(buttons.length)
  })

  it('どの説明にも、文字と中身があり、番号が重ならない', async () => {
    const seen = new Map<string, ButtonAnswer>()
    for (const screen of Object.keys(buttonScreens)) for (const item of (await loadScreenButtons(screen)).explained) seen.set(item.id, item)
    expect(seen.size).toBeGreaterThan(1000)
    expect([...seen.values()].filter((item) => !item.label || !item.what)).toEqual([])
  })
})
