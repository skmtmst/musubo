export interface InstagramConnectionStatus {
  state: 'unconfigured' | 'disconnected' | 'connected' | 'expired';
  replyEnabled: boolean;
  dmReconnectRequired?: boolean;
  echoSubscription?: 'ready' | 'unavailable' | 'unknown';
  connection?: {
    /** 接続そのものの id。画面が操作先を指定するときに使う（表示はしない）。 */
    id?: string;
    pageId: string;
    instagramId: string;
    pageName: string;
    username: string | null;
    expiresAt: string;
    dataAccessExpiresAt: string | null;
    version: number;
    syncedAt: string | null;
  };
}
export interface InstagramOAuthPage {
  pageId: string;
  pageName: string;
  instagramId: string;
}
export interface InstagramProfile {
  id: string;
  username?: string;
  name?: string;
  biography?: string;
  profile_picture_url?: string;
  followers_count?: number;
  media_count?: number;
}
export interface InstagramPost {
  id: string;
  caption?: string;
  media_type?: string;
  media_url?: string;
  thumbnail_url?: string;
  permalink?: string;
  timestamp?: string;
}
export interface InstagramReceivedMessage {
  id: string;
  senderId: string;
  recipientId: string;
  content: string;
  receivedAt: string;
  attachments: Array<{ type: string; url: string | null }>;
}

/** 店・受信したInstagram・相手の組を指定する。IDの文字列から経路を推測しない。 */
export interface InstagramConversationRef {
  lineAccountId: string;
  instagramId: string;
  senderId: string;
}
export type InstagramReplyState = 'ready' | 'disconnected' | 'permission_required';
export interface InstagramConversationDetail {
  messages: Array<{ id: string; content: string; createdAt: string; direction: 'incoming' | 'outgoing' }>;
  replyState: InstagramReplyState;
  friendName?: string;
  friendPictureUrl?: string | null;
  pendingReply: {
    key: string;
    content: string;
    canResolve: boolean;
    canResolveNotSent: boolean;
    resolveAt: string | null;
    serverNow: string;
    warning: string | null;
  } | null;
  reconciliationWarning: string | null;
  lateEchoNotice: string | null;
}
export interface InstagramReplyInput { text: string }
export interface InstagramReplyResult { messageId: string | null; replayed: boolean }
export interface InstagramResolveReplyInput {
  key: string;
  outcome: 'sent' | 'not_sent';
  reason?: string;
}

export interface InstagramInboxConversation {
  id: string;
  channel: 'instagram';
  lineAccountId: string;
  instagramId: string;
  instagramUsername: string | null;
  friendId: string;
  friendName: string;
  friendPictureUrl?: string | null;
  lastMessageContent: string;
  lastMessageAt: string;
  lastMessageDirection: 'incoming' | 'outgoing';
  isUnread: boolean;
}
export interface InstagramInboxPage {
  conversations: InstagramInboxConversation[];
  total: number;
  nextCursor: string | null;
}
