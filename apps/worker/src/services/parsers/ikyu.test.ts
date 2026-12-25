import { describe, expect, it } from 'vitest';
import { parserFor } from './index.js';

const parse = (subject: string, body = '') =>
  parserFor('ikyu')!.parse({ subject, body, dateHeader: 'Thu, 24 Dec 2026 16:13:41 +0900' });
const NEW = '【新規_現地決済】予約受付のお知らせ  [予約NO：IR0000000001] 通知NO：1【店舗ID：100001】';

describe('一休の予約メール', () => {
  it('送信テストと店舗情報の変更は、予約ではない知らせとして扱う', () => {
    expect(parse('【一休.comレストラン 送信テスト】テスト店舗 様').kind).toBe('notice');
    expect(parse('【一休.comレストラン レストラン情報変更通知】 テスト店舗 様').kind).toBe('notice');
  });

  it('知らない件名は予約として扱わない', () => {
    expect(parse('【重要】一休からのお知らせ').kind).toBe('unknown');
    expect(parse('Fwd: 【新規】予約受付のお知らせ').kind).toBe('unknown');
  });

  it('空の項目で次の行の値を拾わない', () => {
    const parsed = parse(NEW, '●予約番号　：IR0000000001\n●来店代表者氏名　：\n●来店代表者連絡先：09000000000\n●キャンセル理由　：\n●コメント　：なし');
    expect(parsed.customerName).toBeUndefined();
    expect(parsed.cancelReason).toBeUndefined();
  });

  it('コースはプラン番号ではなくプラン名を読む', () => {
    expect(parse(NEW, '●プランNo　：10000001\n●プラン　：お席のみ').courseName).toBe('お席のみ');
  });

  it('件名と本文の予約番号が違うメールは止める', () => {
    expect(parse(NEW, '●予約番号　：IR0000000002').validationError).toBe('ikyu_reservation_id_mismatch');
  });
});
