import { describe, expect, it } from 'vitest'
import { classifyReply, dismissible, nextUnsettled, type UnsettledEvent, type UnsettledKind, type UnsettledWrite } from './unsettled-writes'

/*
 * 控えの決まりの表（状態×出来事）。升を1行ずつ試す。
 * 状態：なし／最初の返事待ち（first）／再送の返事待ち（retry）／不明（unknown）／不明で再送が断られた（unknown・refused）
 * 出来事：同じ組で送る／違う組で送る／成功／はっきり断られた／分からない返事／鍵の違う返事／［確かめた］（後の読み取りが成功・前の読み取り・失敗）
 */
const P = { cardId: 'c1', friendId: 'f1', count: 2 }
const OTHER = { ...P, count: 3 }
const write = (kind: UnsettledKind, phase: UnsettledWrite['phase'], refused = false): UnsettledWrite<typeof P> => ({ accountId: 'acc-1', kind, payload: P, requestId: 'req-1', phase, refused, since: 10 })
const send = (kind: UnsettledKind, payload = P): UnsettledEvent<typeof P> => ({ type: 'send', accountId: 'acc-1', kind, payload, requestId: 'req-new' })
const reply = (r: 'success' | 'refused' | 'unknown', requestId = 'req-1'): UnsettledEvent<typeof P> => ({ type: 'reply', requestId, reply: r, tick: 20 })
const dismiss = (readOkTick: number | null): UnsettledEvent<typeof P> => ({ type: 'dismiss', readOkTick })

type Row = [string, UnsettledWrite<typeof P> | null, UnsettledEvent<typeof P>, 'removed' | 'same' | Partial<UnsettledWrite>, boolean]

const rows = (kind: UnsettledKind): Row[] => [
  // なし
  ['なし × 送る', null, send(kind), { phase: 'first', requestId: 'req-new', refused: false }, true],
  ['なし × 返事', null, reply('success'), 'removed', false],
  ['なし × ［確かめた］', null, dismiss(99), 'removed', false],
  // 最初の返事待ち
  ['first × 同じ組で送る', write(kind, 'first'), send(kind), 'same', false],
  ['first × 違う組で送る', write(kind, 'first'), send(kind, OTHER), 'same', false],
  ['first × 成功', write(kind, 'first'), reply('success'), 'removed', true],
  ['first × はっきり断られた（最初だけ外す）', write(kind, 'first'), reply('refused'), 'removed', true],
  ['first × 分からない返事', write(kind, 'first'), reply('unknown'), { phase: 'unknown', since: 20, refused: false, requestId: 'req-1' }, true],
  ['first × 鍵の違う返事', write(kind, 'first'), reply('success', 'req-other'), 'same', false],
  ['first × ［確かめた］', write(kind, 'first'), dismiss(99), 'same', false],
  // 再送の返事待ち
  ['retry × 送る', write(kind, 'retry'), send(kind), 'same', false],
  ['retry × 成功（同じ鍵の再送が成功）', write(kind, 'retry'), reply('success'), 'removed', true],
  ['retry × はっきり断られた（外さず鍵を残す）', write(kind, 'retry'), reply('refused'), { phase: 'unknown', refused: true, requestId: 'req-1', since: 10 }, true],
  ['retry × 分からない返事', write(kind, 'retry'), reply('unknown'), { phase: 'unknown', refused: false, requestId: 'req-1', since: 10 }, true],
  ['retry × 鍵の違う返事', write(kind, 'retry'), reply('success', 'req-other'), 'same', false],
  ['retry × ［確かめた］', write(kind, 'retry'), dismiss(99), 'same', false],
  // 不明
  ['unknown × 違う組で送る', write(kind, 'unknown'), send(kind, OTHER), 'same', false],
  ['unknown × 成功（遅れて届いた同じ鍵の返事）', write(kind, 'unknown'), reply('success'), 'removed', true],
  ['unknown × はっきり断られた', write(kind, 'unknown'), reply('refused'), { phase: 'unknown', refused: true, requestId: 'req-1' }, true],
  ['unknown × 分からない返事', write(kind, 'unknown'), reply('unknown'), { phase: 'unknown', refused: false, requestId: 'req-1' }, true],
  ['unknown × 鍵の違う返事', write(kind, 'unknown'), reply('success', 'req-other'), 'same', false],
  ['unknown × ［確かめた］（読み取りの失敗）', write(kind, 'unknown'), dismiss(null), 'same', false],
  ['unknown × ［確かめた］（不明になる前の読み取り）', write(kind, 'unknown'), dismiss(10), 'same', false],
  // 不明で再送が断られた
  ['unknown・refused × 同じ組で送る', write(kind, 'unknown', true), send(kind), kind === 'card-create' ? 'same' : { phase: 'retry', refused: true, requestId: 'req-1' }, kind !== 'card-create'],
  ['unknown・refused × 成功', write(kind, 'unknown', true), reply('success'), 'removed', true],
  ['unknown・refused × ［確かめた］（読み取りの失敗）', write(kind, 'unknown', true), dismiss(null), 'same', false],
  ['unknown・refused × ［確かめた］（不明になる前の読み取り）', write(kind, 'unknown', true), dismiss(9), 'same', false],
  ['unknown・refused × ［確かめた］（後の読み取りが成功）', write(kind, 'unknown', true), dismiss(11), 'removed', true],
]

describe.each(['grant', 'legacy-use'] as const)('再送できる種類（%s）', (kind) => {
  it.each([
    ...rows(kind),
    ['unknown × 同じ組で送る（同じ鍵で再送）', write(kind, 'unknown'), send(kind), { phase: 'retry', requestId: 'req-1', refused: false }, true] as Row,
    ['unknown × ［確かめた］（後の読み取りが成功でも、再送が断られるまでは出さない）', write(kind, 'unknown'), dismiss(11), 'same', false] as Row,
  ])('%s', (_name, now, event, expected, accepted) => {
    const result = nextUnsettled(now, event)
    expect(result.accepted).toBe(accepted)
    if (expected === 'removed') expect(result.next).toBeNull()
    else if (expected === 'same') expect(result.next).toBe(now)
    else expect(result.next).toMatchObject(expected)
  })
})

describe('カードの作成（サーバーに鍵が無いので再送しない）', () => {
  it.each([
    ...rows('card-create'),
    ['unknown × 同じ組で送る（再送しない）', write('card-create', 'unknown'), send('card-create'), 'same', false] as Row,
    ['unknown × ［確かめた］（後の読み取りが成功）', write('card-create', 'unknown'), dismiss(11), 'removed', true] as Row,
  ])('%s', (_name, now, event, expected, accepted) => {
    const result = nextUnsettled(now, event)
    expect(result.accepted).toBe(accepted)
    if (expected === 'removed') expect(result.next).toBeNull()
    else if (expected === 'same') expect(result.next).toBe(now)
    else expect(result.next).toMatchObject(expected)
  })
})

describe('返事の分け方', () => {
  it.each([
    ['400', { status: 400 }, 'refused'],
    ['404', { status: 404 }, 'refused'],
    ['409（内容が違う）', { status: 409 }, 'refused'],
    ['422', { status: 422 }, 'refused'],
    ['408（時間切れ）', { status: 408 }, 'unknown'],
    ['429（混雑）', { status: 429 }, 'unknown'],
    ['409（処理中）', { status: 409, code: 'operation_pending' }, 'unknown'],
    ['500', { status: 500 }, 'unknown'],
    ['503', { status: 503 }, 'unknown'],
    ['通信断（状態なし）', new TypeError('Failed to fetch'), 'unknown'],
    ['形の違う返事（状態なし）', new Error('カード一覧を読み込めませんでした。'), 'unknown'],
    ['null', null, 'unknown'],
  ] as const)('%s', (_name, caught, expected) => {
    expect(classifyReply(caught)).toBe(expected)
  })
})

describe('［確かめた］を出してよいか', () => {
  it('不明になった後に始めた読み取りが成功している時だけ', () => {
    expect(dismissible(write('card-create', 'unknown'), 11)).toBe(true)
    expect(dismissible(write('card-create', 'unknown'), 10)).toBe(false)
    expect(dismissible(write('card-create', 'unknown'), null)).toBe(false)
    expect(dismissible(write('card-create', 'retry'), 11)).toBe(false)
    expect(dismissible(write('grant', 'unknown'), 11)).toBe(false)
    expect(dismissible(write('grant', 'unknown', true), 11)).toBe(true)
    expect(dismissible(null, 11)).toBe(false)
  })
})
