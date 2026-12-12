import { oldBookNotice } from '../lib/old-book-notice.js';

/** 旧予約URLの案内。管理API・本人情報の読込や予約送信は行わない。 */
export function initBooking(): void {
  const container = document.getElementById('app');
  if (container) container.innerHTML = oldBookNotice();
}
