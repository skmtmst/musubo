> 用途：3経路の受信箱をつなぐ画面担当向けのAPI契約｜区分：実装の説明｜確認日：2026-12-12（日本時間）

# 店の受信箱と統括の共有メール

`GET /api/chats?lineAccountId=...&channel=all|line|instagram|email` は店の会話一覧。`channel=all` は3経路を最新順にまとめる（`sort=unread_first` も指定可）。明示しない既存LINEの呼出は互換動作を保つ。検索・担当者・未読・要返信・1時間以上待ちの条件は件数と同じ範囲へ適用する。共有メールは混ぜない。

`channel` と `lineAccountId` を行に返し、IGは `instagramId`・`instagramUsername`・`friendId`、店メールは `emailSource: account`・`threadId`・`connectionId`・`canReply: false` を返す。LINE以外のIDを友だちIDとして扱わず、IDの文字列から経路を推測しない。共有型は `InboxConversationTarget` と `InboxQuickCounts`。

`GET /api/chats/quick-counts` は同じ店・検索等の条件で `all/reply/overdue` と各経路の内訳 `line/instagram/email` を返す。取得失敗を0件へ変えない。既読は各経路の専用APIを呼び、他の担当者の既読や対応状況を変えない。

ページ追加は共通の `beforeAt/beforeId/beforeUnread` カーソルで行い、3経路とも同じ境界より後を取得してからまとめる。`nextCursor` の値を次回へ渡す。未読優先の追加取得では `beforeUnread` は必須。最終ページの `nextCursor` は `null`。日時にオフセットが無い既存値は日本時間として比較する。ある経路の追加取得で他の行を削除しない。

共有メールは `/hq/inbox` から既存 `/api/support/*` を使う。統括の権限と `account_scope=all`、既存のサポート権限を両方検証し、店の指定付きでは共有メールを返さない。店限定メンバー・他の統括・閲覧者による更新・権限のない直接ID指定を拒否する。店選択の画面ゲートを一括解除する必要はない。

撮影用APIは `VISUAL_QA_INBOX_CHANNELS=1`。固定の見本だけを返し、保存・外部送信をしない。I1のIGとI2の店メールのAPIが前提。I3で新しいmigrationは追加しない。

保存検索 `channels` は `line/instagram/email` を受け付ける。Instagramには共有の担当者・対応状況が無いため、担当者指定や対応状況の一部指定・期限超過には含めない。店メールは受信専用で担当未割当として扱い、共有メールを保存検索の件数へ混ぜない。SLAの絞り込みはLINE専用で、他の経路との混合では400を返す。
