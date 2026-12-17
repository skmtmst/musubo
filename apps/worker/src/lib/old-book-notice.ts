import { escapeHtml } from './html-escape.js';

/** 旧カレンダー予約は終了し、本人情報や管理APIを読み込まず現行の入口を案内する。 */
export function oldBookNotice(entryUrl: string | null = null): string {
  return `<main class="card"><h1>このページは移動しました</h1>
<p>予約は LINE のトークのメニューから行えます</p>
${entryUrl ? `<p><a href="${escapeHtml(entryUrl)}">この店の予約を開く</a></p>` : ''}</main>`;
}
