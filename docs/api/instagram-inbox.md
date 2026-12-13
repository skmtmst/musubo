> 用途：受信箱の画面担当へ渡すAPI契約｜区分：実装の説明｜確認日：2026-12-12（日本時間）

# Instagram受信箱のAPI

I1の契約。共通型は `packages/shared/src/instagram.ts`、Webクライアントは既存の `api.instagram` に追加する。会話の指定には `lineAccountId`（店）・`instagramId`（受信したIG）・`senderId`（相手）の3つを使う。IDの文字列を解析して経路を決めない。

| メソッド・URL | 入出力 |
|---|---|
| GET `/api/instagram/inbox-status?lineAccountId=...` | `{ success, data: { state: ready / disconnected / permission_required } }` |
| GET `/api/instagram/inbox?lineAccountId=...` | `{ success, data: { conversations, total, nextCursor } }`。行は `channel: instagram`、`instagramId`、`instagramUsername`、`lineAccountId`、`friendId` を持つ |
| GET `/api/instagram/conversations/:senderId?lineAccountId=...&instagramId=...` | `InstagramConversationDetail`。時刻の基準はサーバー。messagesは古い順 |
| POST 上記会話URLの `/read` | 自分の既読だけを更新。受信先IGを必ず指定 |
| POST `/api/instagram/messages/:id/reply?lineAccountId=...` | 本文 `{ text }`、ヘッダー `Idempotency-Key` 必須。成功 `{ messageId, replayed }` |
| POST 上記会話URLの `/resolve` | `{ key, outcome: sent / not_sent, reason? }`。owner/adminだけが確認可能 |

会話読取は受信箱の閲覧権限、返信は編集権限。代理ログインの返信・結果確定は禁止。期限切れは最後の受信から24時間で、送信口でも検証する。失敗時は本文と送信キーを保持。結果不明は502、二重送信・期限・接続・権限不足は409、入力不正400、対象外404、アクセス不可403。

`pendingReply.canResolveNotSent` は false。会話に見当たらないことを未送信の証拠にせず、結果不明のまま再送を止める。owner/adminによる送信済みの確認を提供する。店メールは受信専用の別契約（I2）。3経路を混ぜた一覧と件数はI3。

撮影用APIは `VISUAL_QA_INSTAGRAM_INBOX=ready|unknown|expired|permission_required|disconnected|error` で起動する。既定は既存撮影を保持。見本は固定の作り物で、外部送信・保存をしない。模擬成功はMeta実送受信の合格ではない。
