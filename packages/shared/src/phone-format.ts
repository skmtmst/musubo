import { normalizePhone } from './phone.js';
import { formatPostalCode } from './form-layout.js';

/**
 * 固定電話の市外局番ごとの区切り。先頭の 0 を除いた番号の頭で、上から順に見る。
 * 出どころ：Google libphonenumber の日本の表示の決まり（Apache-2.0）。
 */
const LANDLINE: ReadonlyArray<readonly [groups: readonly [number, number, number], head: RegExp]> = [
  [[4, 3, 3], /^(?:(?:12|57|99)0)/],
  [[5, 1, 4], /^(?:1(?:267|3(?:7[247]|9[278])|466|5(?:47|58|64)|6(?:3[245]|48|5[4-68]))|499[2468]|5(?:769|979[2-69])|7468|8(?:3(?:8[7-9]|96[2457-9])|477|51[2-9])|9(?:802|9(?:1[23]|69))|1(?:45|58)[67])/],
  [[2, 4, 4], /^(?:3|4(?:2(?:0|9[02-69])|7(?:0[019]|1))|6[1-9])/],
  [[3, 3, 4], /^(?:1(?:1|5(?:4[018]|5[017])|77|88|9[69])|2(?:2[127]|3[0-269]|4[59]|5(?:[1-3]|5[0-69]|9(?:17|99))|6(?:2|4[016-9])|7(?:[1-35]|8[0189])|8(?:[16]|3[0134]|9[0-5])|9(?:[028]|17))|4(?:2(?:[13-79]|8[014-6])|3[0-57]|[45]|6[248]|7[2-47]|9[29])|5(?:2|3(?:[045]|9(?:[0-58]|6[4-9]|7[0-35689]))|4[0-369]|5[29]|8[02389]|9[0-3])|7(?:2[02-46-9]|34|[58]|6[0249]|7[57]|9(?:[23]|4[0-59]|5[01569]|6[0167]))|8(?:2(?:[1258]|4[0-39]|9[0169])|3(?:[29]|60|7(?:[017-9]|6[6-8]))|49|51|6(?:[0-24]|36[2-57-9]|5(?:[0-389]|5[23])|6(?:[01]|9[178])|7(?:2[2-468]|3[78])|9[0145])|7[0-468]|8[68])|9(?:4[15]|5[138]|7[156]|8[189]|9(?:[1289]|3(?:31|4[357])|4[0178]))|(?:8294|96)[1-3]|2(?:57|93)[015-9]|(?:223|8699)[014-9]|(?:25[0468]|422|838)[01]|(?:48|8292|9[23])[1-9]|(?:47[59]|59[89]|8(?:68|9))[019])/],
  [[4, 2, 4], /^(?:[14]|[289][2-9]|5[3-9]|7[2-4679])/],
];
const split = (digits: string, groups: readonly number[]): string => {
  const parts: string[] = [];
  let at = 0;
  for (const size of groups) { if (at < digits.length) parts.push(digits.slice(at, at + size)); at += size; }
  return parts.join('-') + digits.slice(at);
};

/**
 * 電話番号に、日本の書き方のハイフンを入れる。全角・ハイフンあり・なしのどれで入れても同じ形になる。
 * 携帯・IP電話は打っている途中から、固定電話は 10 けたそろった時に区切る。電話番号でない文字は変えない。
 */
export function formatPhone(input: string): string {
  const digits = normalizePhone(input);
  if (!/^0\d*$/.test(digits) || digits.length > 11) return input;
  if (/^0800/.test(digits)) return split(digits, [4, 3, 4]);
  if (/^0[5-9]0/.test(digits) && !/^0570/.test(digits)) return split(digits, [3, 4, 4]);
  if (digits.length !== 10) return digits;
  const groups = LANDLINE.find(([, head]) => head.test(digits.slice(1)))?.[0];
  return groups ? split(digits, groups) : digits;
}

/** 郵便番号に、ハイフンを入れる。4 けた目を打った時から区切る。 */
export function formatPostalInput(input: string): string {
  const digits = normalizePhone(input).replace('〒', '');
  if (!/^\d+$/.test(digits) || digits.length > 7) return input;
  return digits.length === 7 ? formatPostalCode(digits) : split(digits, [3, 4]);
}
