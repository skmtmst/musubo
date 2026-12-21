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

## DB変更と実媒体での確認

migration **809_instagram_inbox.sql**（2026-12-12オーナー承認、適用は司令塔）。新規表は `instagram_inbox_reads`（担当者・店・受信先IGと相手の組・既読時刻）と `instagram_outbound_messages`（送信キー・店・受信先IG・相手・送信担当者・本文・状態・MetaメッセージID・作成/送信/確認時刻・確認者・根拠種別/証拠）。既存表への列追加・表作り直しなし。受信会話と未確定送信に索引を追加。古い候補768/798は使用しない。

本物の送受信の確認には、許可されたIGプロアカウント、アプリ/IG側のテスター設定、`instagram_business_basic` と `instagram_business_manage_messages` の付与・再接続、署名確認できるHTTPS Webhook・messages購読が必要。他者のIGアカウントを扱う場合はAdvanced Accessが必要。既存の投稿権限は維持する。秘密値はこの文書や試験へ記載しない。

Meta公式 [Send Messages](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/messaging-api) を2026-12-12に確認。通常24時間の返信窓を今回の上限にし、広告・Human Agentの延長は実装しない。実アカウントでは受信→受信先IGから返信→再読込、接続/権限失効、期限超過、結果不明、共有接続の二重返信、添付受信を司令塔の承認済み環境で確認する。今回は模擬送信のみで、本物の送受信の合格とはしない。

配備順は **809のDB適用 → Worker配備**。新表を既読・返信・停止/削除の処理が参照するため、Workerだけを先行配備しない。

停止の注意：停止・アーカイブの専用処理は同じWorker内の進行中送信へ中断を通知し、送信開始直前にもDBで停止を検査する。汎用更新や別Workerからの停止、すでにMetaが受理した送信は完全には取り消せない。結果不明の台帳を残し、未送信と決めつけて再送しない。
