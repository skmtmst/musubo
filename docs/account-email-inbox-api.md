> 用途：APIの契約と反映前の設定手順｜区分：実装の説明｜確認日：2026-12-26（日本時間）

# 店メールのAPI（受信と返信）

つなぎ方は2つ。**ログイン**（IMAPで読み、SMTPで返信する。2026-12-26）と、**転送**（読むだけ。2026-12-12）。店舗用のAPIに共有メールを含めず、取得失敗時も共有メールへ切り替えない。

## 画面担当との契約

型は `packages/shared/src/account-email.ts`、Webクライアントは `api.accountEmail`。
`accountEmailFixtures(accountId)` を `@line-crm/shared` から読み、成功時は `{success:true,data:fixture.connected}` 等で包む。
接続の disconnected/setup/pending/connected/revoked、遅延・期限切れ・自動返信・権限制限、空一覧・本文・添付の見本を用意した。実在の顧客データはない。

| 口（先頭は `/api/account-email/:accountId`） | 役割 |
|---|---|
| GET `/connection` | 接続状態。非秘密の接続世代IDは全員。設定用アドレス・確認文は編集可能なowner/admin/統括担当者だけ |
| POST `/connection` | 転送でつなぐ。`{mailbox}` で世代ごとの転送先を発行。有効接続があれば409 |
| POST `/connection/login` | ログインでつなぐ。`{provider,address,password}` と、サーバーが見つからない時だけ `{imapHost,smtpHost}`。受信と送信の両方に入れた時だけ保存。だめなら422と理由（`LOGIN_REFUSED`・`SERVER_UNKNOWN`・`SEND_REFUSED`・`GOOGLE_HOSTED`・`MICROSOFT_HOSTED`）。1時間に、店20回・人20回・相手のアドレス10回まで |
| POST `/connection/verify` | `{}` で店の元メールへ確認を送信。1時間有効、再送は1分間隔 |
| DELETE `/connection` | `If-Match: "connectionId"` 必須。古い確認画面から別世代を解除しない |
| GET `/inbox` | 店メールのみ。状態・検索・未読・担当・ページの条件で一覧と件数を取得。sort=latestは未読に関わらず最新順、省略時は未読優先 |
| GET `/threads/:id` | 前後の履歴（before/after、同時指定不可）と添付情報 |
| POST `/threads/:id/replies` | `{text,requestId}`。同じ `requestId` は何度送っても1通。1店1日200通まで |
| PATCH `/threads/:id/status` | `{status,expectedRevision}`。新着や同時編集で版が変われば409 |
| POST `/threads/:id/read`、`/read-all` | ログイン中の担当者だけ既読化 |
| GET `/attachments/:id` | 認証付きダウンロード。data.exportの本人確認が必要。公開URLなし |

全APIでログイン・役割・現在の統括と担当店を確認する。会話と添付はその店の接続済み世代のみ。設定変更はowner/admin/統括担当者、受信箱操作は `/chats` の権限が必要。閲覧専用の変更は禁止。
一覧の各行と会話詳細には `channel:'email'`、`accountId`、`connectionId`、`canReply` を返す。詳細には返信できる時の宛先と差出人（`reply`）、できない時の理由（`replyBlocked`：`forward`・`login_failed`・`no_reply`）も付く。本文フィールドは既存共通メールと同じsnake_case。

## ログインでつないだ店（DB 848）

- 実装は `apps/worker/src/features/store-mail/`。つなぐ相手は公開の名前だけ。受信は993の暗号、送信は465（だめなら587で暗号に切り替え）。暗号にならない相手へはパスワードを送らない。
- パスワードは `LINE_CREDENTIAL_ENCRYPTION_KEY` で暗号にして `account_email_logins` に置く。返事・記録・画面に出さない。解除・統括の変更・保管終了で消す。
- 5分ごとの今ある処理と、受信箱でメールを開いた時に読みに行く。つないだ後に届いた物だけを取り込み、お店のメールの既読・未読は変えない。
- 続けて3回断られたら読むのを止め、`login_failed` を出して1回だけ知らせる。通信の失敗は数えず、1時間読めていなければ `unreachable` を出す。
- 同じ1通を3回読めなければ飛ばして知らせ、後ろのメールを止めない。HTML は前から1回だけ読む形で文字にする（重い中身で処理を止めさせない）。
- 会話の相手は返信先（Reply-To）を優先する。差出人と違う時は `reply.differsFromSender` を付け、画面で先に知らせる。
- 返信は送る前に記録し、結果を `sent` か `unknown`（届いたか不明）で残す。送れなかったと分かる物は記録も消す。不明な返信を自動で送り直さない。送っている途中に同じ `requestId` が来たら409 `SENDING`（画面は同じ印で確かめ直す）。
- 自分で解除した店が同じアドレスでつなぎ直すと、会話を新しい接続へ移す。統括が変わった店・別のアドレスでは移さない。接続の番号は毎回変わる。
- Outlook.com はパスワードでつなげないので、転送だけにする。

## 受信と失効

ここから下は、転送でつないだ店の決まり。

確認前は通常メールの本文・添付を保存しない。転送の受信確認が完了すると受理する。
解除・店舗の統括変更・保管終了/無効化で旧宛先を失効させ、旧会話・添付・新着通知は見えなくなる（自分で解除して同じアドレスでつなぎ直した時だけ戻る）。旧 `inbox-` 宛先は共通メールへ流さない。
Message-ID（なければ原文ハッシュ）で同じ送信者の再配信を重複排除し、既読・版・通知・添付を巻き戻さない。
自動返信・バウンス・自ドメイン送信は抑止し、自動返信は送らない。

原文10MiB、添付16個まで。申告値と実バイト数の両方で制限する。添付は既存の画像・PDF・Office・ZIPの内容検査と、テキスト/CSVの検査を通す。危険形式はメールごと受理しない。添付ダウンロードは書き出し権限と監査の対象。`data.export` の再本人確認を通し、`downloadAttachment` の第4引数 `{stepUpToken}` で渡す。本人の既知端末の確認済みセッションには既存の10分間の再利用窓を適用する。代理ログインで個人情報非開示の間は本文を伏せ、添付を拒否する。ダウンロードはoctet-stream・attachment・nosniff・sandbox・no-storeで返す。

## 反映前に司令塔が行うこと（今回未実施）

1. migration **808_account_email_inbox.sql** は2026-12-12にオーナー承認済み（司令塔経由）。店ごとの接続・会話・本文・添付分割・担当別既読の6表と、受信/統括変更/失効のトリガー。旧候補796は使用しない。表の作り直しなし。
2. 他PRとの採番重複を再確認し、DBのdry-run→承認→適用を別工程で進める。I1は809、予約メニューは807の予定。
3. 専用の受信ドメインまたはサブドメインを決める。既存サポートや予約メールの受信ドメインと分け、Workerの `ACCOUNT_EMAIL_DOMAIN` に同じ値を設定する。未設定では発行を503で止める。
4. Cloudflare Email Routingでそのドメインを有効にし、指定されたMXと検証用TXTをDNSへ設定する。発行される `inbox-*` をこのWorkerのemailハンドラへ渡すルールが必要。既存MXを置き換える運用は避け、専用サブドメインを推奨する。DNSと経路の設定はこの作業役はしない。
5. 確認メール送信に既存のXserverメール中継またはSMTPと送信元が必要。既存の送信元認証を使う。
6. 数MiBの添付のD1 BLOB分割保存・一括読込は手元SQLiteのみで確認し、実D1では未検証。検証環境で数MiBの実添付を確認する。Gmail等の店メール側で発行アドレスへの転送を設定し、確認メールの実転送、添付、解除後の拒否、再発行を検証環境で確認する。DNS伝播・実受信・公開画面・公開SHAは模擬試験の成功だけでは完了にしない。

## 別担当との境界

3媒体統合、保存ビュー、ダッシュボード、共通メールの統括専用入口はI3。画面・設定カード・撮影用モックサーバーへの組み込みはI5。共通ルート登録と権限表・feature分類・OpenAPI・共有export・Webクライアントexport・文書目次は最小の追記で、I1との統合時に両方を残す。
