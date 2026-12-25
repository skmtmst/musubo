import {
  baseResult, cleanValue, digitsOnly, normalizeText, numberFrom, parseJapaneseDateTime,
} from './common.js';
import type { ParsedReservationEmail, ParserInput, ReservationEmailParser, ReservationEmailKind } from './types.js';

/**
 * 「●来店日時　　　　：…」の1行を読む。変更のメールでは、変わった項目の印が「○」になる。
 * 値が空の項目（コメントなど）で次の行を拾わないよう、同じ行の中だけを見る。
 */
function field(body: string, label: string): string | undefined {
  return cleanValue(body.match(new RegExp(`^[●○]${label}[ \\t　]*:[ \\t　]*(.*)$`, 'm'))?.[1]);
}

/** 「山田 太郎（やまだ たろう）」の形から、かっこのふりがなを外す。 */
function visitorName(value: string | undefined): string | undefined {
  return cleanValue(value?.replace(/[\s　]*[（(][\s　ぁ-ゖァ-ヺー・]*[）)][\s　]*$/, ''));
}

/** 席管理名称の次の行にある「テーブル席(禁煙)（×1卓）」を優先し、なければ管理名称を使う。 */
function seatLabel(body: string): string | undefined {
  const detail = body.match(/^[●○]席管理名称[^\n]*\n[ \t　]+([^\n]+)$/m)?.[1];
  return cleanValue(detail) ?? field(body, '席管理名称');
}

function kindOf(subject: string): ReservationEmailKind {
  // 決済の種類だけが付いた件名を確定とみなす。申し込みや承認待ちなど、知らない種類は確定にしない。
  if (/^\s*【新規(?:_[^】_]*決済)?】予約受付のお知らせ/.test(subject)) return 'confirmed';
  // 変更後の内容で届く。同じ予約番号の予約を上書きする。
  if (/^\s*【変更(?:_[^】_]*決済)?】予約変更受付のお知らせ/.test(subject)) return 'confirmed';
  if (/^\s*【取消[^】]*】予約取消完了のお知らせ/.test(subject)) return 'cancelled';
  // 管理画面からの送信テストと、店舗情報の変更の知らせ。予約ではない。
  if (/^\s*【一休\.comレストラン (?:送信テスト|レストラン情報変更通知)】/.test(subject)) return 'notice';
  return 'unknown';
}

export const ikyuParser: ReservationEmailParser = {
  key: 'ikyu',
  version: '1',
  parse(input: ParserInput): ParsedReservationEmail {
    const subject = normalizeText(input.subject);
    const body = normalizeText(input.body);
    const kind = kindOf(subject);
    const result = baseResult(kind, input);
    if (kind === 'unknown' || kind === 'notice') return result;

    const externalId = field(body, '予約番号');
    const subjectId = subject.match(/\[予約NO:\s*([^\]\s]+)\s*\]/)?.[1];
    if (externalId && subjectId && externalId !== subjectId) {
      return { ...result, externalId, validationError: 'ikyu_reservation_id_mismatch' };
    }
    return {
      ...result,
      externalId,
      customerName: visitorName(field(body, '来店代表者氏名')),
      customerPhone: digitsOnly(field(body, '来店代表者連絡先')),
      startsAt: parseJapaneseDateTime(field(body, '来店日時')?.replace(/（/g, '(').replace(/）/g, ')')),
      // 取消のメールだけ「利用人数」と書かれる。
      guestCount: numberFrom(field(body, '(?:来店|利用)人数')),
      courseName: field(body, '(?:予約)?プラン'),
      tableLabel: seatLabel(body),
      stayMinutes: numberFrom(field(body, '滞在時間（目安）')),
      mediaStoreCode: subject.match(/【店舗ID:(\d+)】/)?.[1],
      cancelReason: field(body, 'キャンセル理由'),
    };
  },
};
