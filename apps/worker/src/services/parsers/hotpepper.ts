import {
  baseResult, cleanValue, lineValue, multilineField, normalizeText, numberFrom,
  parseJapaneseDateTime,
} from './common.js';
import type { ParsedReservationEmail, ParserInput, ReservationEmailParser, ReservationEmailKind } from './types.js';

function changeBlock(body: string): string | undefined {
  const after = body.split('【変更後】')[1];
  return after?.split('【変更前】')[0];
}

function isChangeCompleted(subject: string, body: string): boolean {
  return subject.includes('変更処理完了') || body.includes('変更処理完了');
}

/** 件名の［］・[] を【】にそろえる。実物の件名は「[リクエスト予約]申し込みがありました (日付)」の形。 */
function bracketed(value: string): string {
  return value.replace(/[\[［]/g, '【').replace(/[\]］]/g, '】');
}

function kindFromHeading(text: string): ReservationEmailKind {
  if (/のキャンセル|キャンセルされました/.test(text)) return 'cancelled';
  if (/【即予約】[^\n]*申し込み/.test(text)) return 'confirmed';
  if (/【リクエスト予約】[^\n]*申し込み/.test(text)) return 'request';
  return 'unknown';
}

function kindOf(subject: string, body: string): ReservationEmailKind {
  if (isChangeCompleted(subject, body)) {
    const status = lineValue(changeBlock(body) ?? '', '■ステータス');
    if (status === '未対応' || status === '相談中') return 'request';
    // 実物：リクエスト予約を店が確定すると「予約確定」になる。
    if (status === '予約確定' || status === '確定') return 'confirmed';
    if (status?.startsWith('キャンセル')) return 'cancelled';
    return 'unknown';
  }
  const bySubject = kindFromHeading(bracketed(subject));
  if (bySubject !== 'unknown') return bySubject;
  // 件名で決まらないときは、本文の見出し（例「【リクエスト予約】の申し込み」）で見る。
  const heading = bracketed(body).split('\n').find((line) => /^\s*【(?:即予約|リクエスト予約)】/.test(line)) ?? '';
  return kindFromHeading(heading.trim());
}

export const hotpepperParser: ReservationEmailParser = {
  key: 'hotpepper',
  version: '2',
  parse(input: ParserInput): ParsedReservationEmail {
    const subject = normalizeText(input.subject);
    const body = normalizeText(input.body);
    const kind = kindOf(subject, body);
    const result = baseResult(kind, input);
    if (kind === 'unknown') return result;
    const details = isChangeCompleted(subject, body) ? (changeBlock(body) ?? '') : body;
    const status = lineValue(details, '■ステータス');
    return {
      ...result,
      externalId: lineValue(body, '■予約依頼番号'),
      customerName: cleanValue(lineValue(body, '■代表者')?.replace(/様$/, '')),
      startsAt: parseJapaneseDateTime(lineValue(details, '■来店日時')),
      guestCount: numberFrom(lineValue(details, '■人数')),
      courseName: lineValue(details, '■コース'),
      tableLabel: multilineField(details, '■席情報'),
      cancelReason: kind === 'cancelled' ? (status || lineValue(details, '■キャンセル理由') || 'キャンセル') : undefined,
    };
  },
};
