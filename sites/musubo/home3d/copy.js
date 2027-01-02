// 案内の文が見えている範囲。数はスクロールの場所 x（止まる所は public/assets/nav.js の STOPS）。
// 止まる所が端の FADE に入ると文が薄くなるので、どの止まる所も端から FADE 以上内側に置く。
export const COPY = [[-1, 0.075], [0.09, 0.275], [0.277, 0.337], [0.35, 0.415], [0.42, 0.545], [0.58, 0.742], [0.745, 0.895], [0.915, 1.015]];
export const FADE = 0.028;

const smooth = (v, a, b) => { const u = Math.max(0, Math.min(1, (v - a) / (b - a))); return u * u * (3 - 2 * u); };

/** x での i 番目の文の、出てくる割合・去る割合・見えているか・出そろったか。 */
export function copyAt(i, x) {
  const [a, b] = COPY[i];
  const shown = x > a - FADE * 0.2 && x < b + FADE * 0.2;
  return { inn: smooth(x, a - FADE * 0.2, a + FADE), out: smooth(x, b - FADE, b + FADE * 0.2), shown, on: shown && x > a + FADE * 0.3, reached: x >= a - FADE };
}
