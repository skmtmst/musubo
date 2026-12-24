// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { cardCreateKey, classifyReply, forgetAllCardCreateKeys, forgetCardCreateKey, forgetUnsettledWrites, settleCardCreateKey, nextUnsettled, type UnsettledEvent, type UnsettledKind, type UnsettledWrite } from './unsettled-writes'

/*
 * 控えの決まりの表（状態×出来事）。升を1行ずつ試す。
 * 状態：なし／最初の返事待ち（first）／再送の返事待ち（retry）／不明（unknown）／不明で再送が断られた（unknown・refused）
 * 出来事：同じ組で送る／違う組で送る／成功／はっきり断られた／分からない返事／鍵の違う返事
 * 外れるのは「最初の送信が成功・はっきり断られた」と「同じ鍵の返事が成功」だけ。
 */
const P = { cardId: 'c1', friendId: 'f1', count: 2 }
const OTHER = { ...P, count: 3 }
const write = (kind: UnsettledKind, phase: UnsettledWrite['phase'], refused = false): UnsettledWrite<typeof P> => ({ accountId: 'acc-1', kind, payload: P, requestId: 'req-1', phase, refused })
const send = (kind: UnsettledKind, payload = P): UnsettledEvent<typeof P> => ({ type: 'send', accountId: 'acc-1', kind, payload, requestId: 'req-new' })
const reply = (r: 'success' | 'refused' | 'unknown', requestId = 'req-1'): UnsettledEvent<typeof P> => ({ type: 'reply', requestId, reply: r })

type Expected = 'removed' | 'same' | Partial<UnsettledWrite>
type Row = [string, UnsettledWrite<typeof P> | null, UnsettledEvent<typeof P>, Expected, boolean]

/** 種類に関わらず同じ升。「不明 × 同じ組で送る」は下で足す。 */
const rows = (kind: UnsettledKind): Row[] => [
  ['なし × 送る', null, send(kind), { phase: 'first', requestId: 'req-new', refused: false }, true],
  ['なし × 返事', null, reply('success'), 'removed', false],
  ['first × 同じ組で送る', write(kind, 'first'), send(kind), 'same', false],
  ['first × 違う組で送る', write(kind, 'first'), send(kind, OTHER), 'same', false],
  ['first × 成功', write(kind, 'first'), reply('success'), 'removed', true],
  ['first × はっきり断られた（最初だけ外す）', write(kind, 'first'), reply('refused'), 'removed', true],
  ['first × 分からない返事', write(kind, 'first'), reply('unknown'), { phase: 'unknown', refused: false, requestId: 'req-1' }, true],
  ['first × 鍵の違う返事', write(kind, 'first'), reply('success', 'req-other'), 'same', false],
  ['retry × 同じ組で送る', write(kind, 'retry'), send(kind), 'same', false],
  ['retry × 違う組で送る', write(kind, 'retry'), send(kind, OTHER), 'same', false],
  ['retry × 成功（同じ鍵の再送が成功）', write(kind, 'retry'), reply('success'), 'removed', true],
  ['retry × はっきり断られた（外さず鍵を残す）', write(kind, 'retry'), reply('refused'), { phase: 'unknown', refused: true, requestId: 'req-1' }, true],
  ['retry × 分からない返事', write(kind, 'retry'), reply('unknown'), { phase: 'unknown', refused: false, requestId: 'req-1' }, true],
  ['retry・refused × 分からない返事（断られた印は残す）', write(kind, 'retry', true), reply('unknown'), { phase: 'unknown', refused: true, requestId: 'req-1' }, true],
  ['retry × 鍵の違う返事', write(kind, 'retry'), reply('success', 'req-other'), 'same', false],
  ['unknown × 違う組で送る', write(kind, 'unknown'), send(kind, OTHER), 'same', false],
  ['unknown × 成功（遅れて届いた同じ鍵の返事）', write(kind, 'unknown'), reply('success'), 'removed', true],
  ['unknown × はっきり断られた', write(kind, 'unknown'), reply('refused'), { phase: 'unknown', refused: true, requestId: 'req-1' }, true],
  ['unknown × 分からない返事', write(kind, 'unknown'), reply('unknown'), { phase: 'unknown', refused: false, requestId: 'req-1' }, true],
  ['unknown × 鍵の違う返事', write(kind, 'unknown'), reply('success', 'req-other'), 'same', false],
  ['unknown・refused × 違う組で送る', write(kind, 'unknown', true), send(kind, OTHER), 'same', false],
  ['unknown・refused × 成功', write(kind, 'unknown', true), reply('success'), 'removed', true],
  ['unknown・refused × はっきり断られた', write(kind, 'unknown', true), reply('refused'), { phase: 'unknown', refused: true, requestId: 'req-1' }, true],
  ['unknown・refused × 分からない返事', write(kind, 'unknown', true), reply('unknown'), { phase: 'unknown', refused: true, requestId: 'req-1' }, true],
  ['unknown・refused × 鍵の違う返事', write(kind, 'unknown', true), reply('success', 'req-other'), 'same', false],
]

const check = (now: UnsettledWrite<typeof P> | null, event: UnsettledEvent<typeof P>, expected: Expected, accepted: boolean) => {
  const result = nextUnsettled(now, event)
  expect(result.accepted).toBe(accepted)
  if (expected === 'removed') expect(result.next).toBeNull()
  else if (expected === 'same') expect(result.next).toBe(now)
  else expect(result.next).toMatchObject(expected)
}

describe.each(['grant', 'legacy-use'] as const)('%s', (kind) => {
  it.each([
    ...rows(kind),
    ['unknown × 同じ組で送る（同じ鍵で再送）', write(kind, 'unknown'), send(kind), { phase: 'retry', requestId: 'req-1', refused: false }, true] as Row,
    ['unknown・refused × 同じ組で送る（同じ鍵で再送）', write(kind, 'unknown', true), send(kind), { phase: 'retry', requestId: 'req-1', refused: true }, true] as Row,
  ])('%s', (_name, now, event, expected, accepted) => check(now, event, expected, accepted))
})

describe('カードを新しく作る時の送信の鍵（店ごとの下書きと一組）', () => {
  it('同じ店では同じ鍵。捨てるのは下書きを捨てた時と、一覧にその id が載った時だけ。店が違えば別の鍵', () => {
    forgetAllCardCreateKeys()
    let n = 0
    const make = () => `key-${++n}`
    expect(cardCreateKey('acc-1', make)).toBe('key-1')
    expect(cardCreateKey('acc-1', make)).toBe('key-1')
    expect(cardCreateKey('acc-2', make)).toBe('key-2')
    // 一覧に載っていない（空・別のカード）なら捨てない。
    settleCardCreateKey('acc-1', [])
    settleCardCreateKey('acc-1', ['card-x'])
    expect(cardCreateKey('acc-1', make)).toBe('key-1')
    // 控えを全部消しても（返事の控え）、鍵は残る。
    forgetUnsettledWrites()
    expect(cardCreateKey('acc-1', make)).toBe('key-1')
    // 一覧に載ったら捨てる。ほかの店の鍵は残る。
    settleCardCreateKey('acc-1', ['card-x', 'key-1'])
    expect(cardCreateKey('acc-1', make)).toBe('key-3')
    expect(cardCreateKey('acc-2', make)).toBe('key-2')
    // 下書きを捨てたら捨てる。
    forgetCardCreateKey('acc-2')
    expect(cardCreateKey('acc-2', make)).toBe('key-4')
    forgetAllCardCreateKeys()
  })
  it('ページを読み直しても残るよう、タブの中の保存にも置く', () => {
    forgetAllCardCreateKeys()
    expect(cardCreateKey('acc-9', () => 'key-saved')).toBe('key-saved')
    expect(window.sessionStorage.getItem('visit-stamp-create-key:acc-9')).toBe('key-saved')
    forgetCardCreateKey('acc-9')
    expect(window.sessionStorage.getItem('visit-stamp-create-key:acc-9')).toBeNull()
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
