/** 店の受信箱の経路。共有メールは統括の別入口で扱う。 */
export type InboxChannel = 'line' | 'instagram' | 'email';
export type InboxChannelFilter = InboxChannel | 'all';

/** 画面はIDの文字列を解析せず、この組から会話の取得先を選ぶ。 */
export type InboxConversationTarget =
  | { channel: 'line'; lineAccountId: string | null; friendId: string }
  | { channel: 'instagram'; lineAccountId: string; friendId: string; instagramId: string; instagramUsername: string | null }
  | { channel: 'email'; lineAccountId: string; emailSource: 'account'; threadId: string; connectionId: string; canReply: boolean };

export interface InboxChannelCounts { all: number; reply: number; overdue: number }
export interface InboxQuickCounts extends InboxChannelCounts {
  line: InboxChannelCounts;
  instagram: InboxChannelCounts;
  email: InboxChannelCounts;
}

export interface InboxListCursor { beforeAt: string; beforeId: string; beforeUnread?: '0' | '1' }
