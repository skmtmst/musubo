// アプリ内 window カスタムイベント名。dispatch 側と listener 側で必ずこの定数を使う
// (文字列リテラル散在だと typo でサイレントに壊れるため)。
export const UNANSWERED_REFRESH_EVENT = 'lh:unanswered-refresh'

/* ★V8 外側: 左メニューの畳み切替。上の帯のボタンと ⌘\ が投げ、Sidebar が受ける。 */
export const SIDEBAR_TOGGLE_EVENT = 'lh:sidebar-toggle'

// 個人別の既読保存後。未対応状態とは別に、未読の集計を取り直す。
export const INBOX_READ_REFRESH_EVENT = 'lh:inbox-read-refresh'
