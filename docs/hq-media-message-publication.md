# 統括メディアの見本URLとLINEへの公開（R1）

- `/api/hq/media/:id/content` は認証付きの管理画面専用URL。選択画面への応答は変更しない。見本URLの拒否はホストを限定せず、別Workerや別ホストでもこのパスを含めば安全側で拒否する。検出器は `/api/hq/media/` 以下の候補を広く拾い、入れ子のJSONやpercent encodingも検査する。
- 統括一斉配信の作成・更新（予約を含む）は `prepareHqBroadcast`、統括ひな形の作成・更新（シナリオ・予約・フォーム等の定義を含む）は `saveTemplate` で保存前に正規化する。
- 本文・吹き出し・直列化したJSON内の見本URLは、公開変換では、このWorkerの所属確認済み原本に限り公開コピーへ置換する（見本URLの拒否はホストを問わない）。公開APIも同じ `withHqMediaMessagePublication` を使う。
- 公開の予約・公開台帳・本文を同じD1 batchで確定する。R2は先に書き、DB保存失敗時も実体を削除せず保全する。原本の所属・キー・ゴミ箱・アーカイブ・公開取消をbatch内でも確認する。
- 公開済み原本は同じ公開コピーを利用する。同時公開の競合は勝者のコピーで再試行する。自動変換では withdrawn を再有効化しない。再公開は統括の明示操作のみ。
- 別統括・別Workerの見本・ゴミ箱・アーカイブ・取消済み・容量不足等は理由付き422で保存を拒否する。既存の公開URLは変更しない。
- 各店へ写す時点には既に公開URLだけが入る。共通の message set 検査とLINEメッセージ組立ても見本URLを拒否する。
- ログインした担当者（`c.get('staff')` あり。APIキー連携を含む）の `/api/*` のJSON本文を原則すべてHTTP共通境界で検査し、見本URLを422にする。保存入口の許可リストは使わず、`middleware/line-message-save-routes.ts` の理由付き除外リストを使う。元のストリームを1MBまで読んで後続へ復元し、超過は413で残りを読まない。本文なしPOSTは本文を作らず通す。multipart・バイナリ等は消費せず各入口へ渡す。従来どおりContent-Type未指定・text/plainで送られたJSONも検査し、JSONではないテキストは復元して通す。店の配信はルート単体でもこの境界を持つ。
- 新しい統括の保存入口を追加する場合は、この公開準備と保存batchを組み合わせるまでは見本URLを拒否する。新しい公開・参照経路はpurge側の参照台帳のレビュー対象。

R2の削除、既存データの変換、migration 813/815の変更、画面変更は行わない。

## S1・S2の追加保護

- 新しい公開キーは統括ID・原本media ID・原本の不変キーからSHA-256で決める。同じ原本は入力エラー・再試行・同時保存でも同じ実体/予約を使う。R2は存在しないときだけ書き、公開した実体を上書きしない。既存の公開台帳がある場合は従来のURLを優先する。
- 保留済み予約は期限後も同じ1件を延長する。既に容量へ数えている予約を二重に加算しない。期限切れでまだ数えていない予約の復帰だけは単一UPDATE内で容量を確認する。815は変更しない。
- 配信名・ひな形名の必須チェックは公開コピーの準備より前。その他の入力エラーで残ったコピーも1原本につき1件を超えず、修正後の保存で公開台帳へ移る。
- `scripts/line-message-ingress.test.ts` はWorkerのHono登録済みルートを実行時に列挙する。JSONを受ける全ルートを含む上位集合で、項目名や `c.req.json` / `validatedInputBody` の使い方に依存しない。importしたハンドラー、サービス委譲、`.on`、ループ、子ルーターのprefixを含め、対象にも理由付き除外にも入らない入口は失敗させる。各入口に見本URL入りJSONを送り共通境界の422または除外による通過も確認する。統括の公開変換付き4入口だけは通過する。共通parse/buildの拒否試験も残す。

## T1：共通境界の除外

| 入口 | 理由 |
| --- | --- |
| `/api/integrations/slack/events` | Slackの署名付きイベントを受ける |
| `/api/integrations/codex-slack/events` | Codexの署名付き作業報告を受ける |
| `/api/integrations/ai-loop/reports` | AIループの署名付き報告を受ける |
| `/api/integrations/stripe/webhook` | Stripeの署名付き通知を独自上限で受ける |
| `/api/integrations/eccube/events` | ECの署名付きイベントを受ける |
| `/api/integrations/eccube/columns` | ECの記事連携通知を独自上限で受ける |
| `/api/integrations/eccube/coupon-usages` | ECのクーポン利用通知を独自上限で受ける |
| `/api/*/webhook*` | 外部通知の専用署名検証と独自容量制限を維持する |
| `/api/internal/*` | 配備などシステム間の通知を受ける |
| `/api/meet-callback` | Meetの外部コールバックを受ける |
| `/api/conversions/ingest/*` | 外部のコンバージョン通知を取りこぼさない |
| `/api/instagram/webhook` | Instagramの署名付き通知をそのまま受ける |
| `/api/client-errors` | 不具合報告に問題のURLを引用する |
| `/api/chats/*` | 文章のリンク・相談の引用だけを扱い、画像は添付キーで送る |
| `/api/support/*` | 問い合わせと担当者の返信を扱う |
| `/api/hq/support/*` | 統括への相談本文と添付を扱う |
| `/api/ops/support/*` | 運営の相談返信・返信ひな形を扱う |
| `/api/images` | 独自の画像10MB上限を維持する |
| `POST /api/hq/media` | 原本base64アップロードの画像10MB上限を維持する |
| `POST /api/hq/banners/projects/:id/uploads` | バナー素材の画像10MB上限を維持する |
| `POST /api/liff/nen/pets` | 登録時の写真1.5MB上限を維持する |
| `POST /api/liff/nen/pets/:id/photo` | 写真1.5MB上限を維持する |
| `POST /api/liff/nen/photos` | 投稿写真8MB上限を維持する |

アップロード以外の配信設定を広く除外しない。統括の公開変換付き入口（配信・ひな形のPOSTとID付きPATCH）は検査対象のまま、それぞれの保存処理に公開変換を任せる。

## T1：修正前の再現と回帰試験

- 基準：`cf3283ed764ac2c0245515b76ee066c93676292a`（#566統合済み）。
- `src/routes/hq-media-save-ingress.test.ts` は実ルートとテスト用SQLiteで確認。旧境界では友だち追加ルール201、オートメーション下書き200、LINE通知201、EC通知200で見本URLが各1件保存され、期待422・DB残存0件の4試験が失敗する。公開画像URLと問い合わせ・エラー報告の対照は成功する（4 failed / 2 passed、終了コード1）。
- オートメーションの `params.content` 自体は既存のbuildMessage防御があるため、再現は正常なcontentと別名の `params.imageUrl` を組み合わせる。下書きに残る見本URLを本文全体の境界で拒否する試験であり、この追加項目が送信に使われることを主張するものではない。
- 修正後は4入口すべて422で見本URLをDBへ残さない。公開画像URLは保存できる。実際の問い合わせ・エラー報告はURLを引用しても2xx。本文なしPOST、multipart、独自上限のアップロード、1MB超過413、統括公開変換、送信直前防御も維持する。


## U1：外部通知を巻き込まないための保護

- 匿名の外部通知・公開LIFFは本文を読まず通す。さらに外部連携・webhook・内部通知・Meet・コンバージョン・Instagramを理由付きで明示除外し、将来担当者が付いても共通境界では止めない。各入口の既存の署名検証・独自上限は維持する。
- 修正前のSlack events再現は期待200に対して422（1 failed / 21 passed、終了コード1）。修正後は署名付き実Slack eventsでもURLを引用して200、担当者あり・なしの両方を確認する。全13種類の外部通知は1MB超過の本文も共通境界で消費・変更しない。
- 生の本文に見本URL候補がなければ深いJSON・URL解析を省く。大文字小文字、slash escape、percent encodingの候補を軽く確認し、Unicode escapeやドット区間の正規化が必要な場合も従来の検出へ回す。
- U1時点では `/line-api/*` の手動送信中継は範囲外。後続の保護は下記「中継・MCP」を参照。


### LOW：事前判定と除外範囲の仕上げ

- 逆スラッシュ区切りと途中の改行を含む見本URLは、修正前に保存ハンドラーまで通過して200となる（期待422の2試験が失敗、2 failed / 42 passed、終了コード1）。候補判定用の本文だけ逆スラッシュをslashに揃え、JSONの改行・復帰・タブのescapeと生の空白制御文字を除く。元本文は変更しない。
- `/api/integrations/*` 全体は除外せず、実登録された外部通知7入口に限定する。Googleカレンダー・スプレッドシート・TikTok・Slack操作と今後の新しい管理入口は検査対象に入り、通常のJSONは200、見本URLがあれば422となる。
- 当時範囲外とした `/line-api/*` と `/mcp` は、下記「中継・MCP」で保護する。


## 中継・MCP：見本URLの保存・送信拒否

- `/line-api/v2/bot/message/{push,reply,multicast,broadcast,narrowcast}` のPOSTは、認証・既存の容量制限後に `messages` 全体（text・画像・Flex等の入れ子を含む）を既存の見本URL検査へ渡す。検出時は上流fetch・送信履歴保存より前に422、`HQ_MEDIA_PREVIEW_NOT_DELIVERABLE` と公開画像の選び直しを案内する。URLや秘密値はエラーへ転記しない。
- 拒否時は共通loggerへ `line_proxy_hq_preview_rejected.push` / `.reply` / `.multicast` / `.broadcast` / `.narrowcast` の固定イベント名だけを渡す。本文・URL・顧客ID・アカウントID等は渡さない。通常の中継成功ではこの拒否ログを出さない。
- 422はこの中継が返す応答であり、LINE本来の400とは区別する。中継を使うCodex等は `code: HQ_MEDIA_PREVIEW_NOT_DELIVERABLE` を見たら同じ本文を自動再送しない。統括で公開した画像を選び直して本文を修正してから、新しい送信として実行する。HTTPステータスは422のままとする。
- `X-Line-Harness-Source: manual` は従来どおり1対1 push限定で、上流へ転送しない。通常文・店の公開 `/images/...` は本文を変えず通す。その他のAPI中継、バイナリアップロード、上流応答、認証・停止・送信キー・容量制限の扱いは維持する。不正JSONの扱いも既存経路へ任せる。
- `/mcp` の登録済み9道具を確認。本文を書き込む `create_broadcast_draft` / `update_broadcast_draft` は本文検証後・DB保存前に見本URLを拒否する。`request_broadcast_send` は保存済み本文と吹き出しを依頼・再送の前に確認し、旧版で残った見本URLも拒否する。この道具は模擬配信の承認依頼であり、直接LINEへ実送信しない。
- 残る6道具（人数・タグ・配信一覧・配信結果・予約件数・分析の参照）は本文を保存・送信しないため変更しない。
- MCPの拒否はHTTP 200のJSON-RPC `result.isError: true` と `content` のテキストで理由を返す。拒否した本文・URLは応答や呼出ログへ書かず、本文・版・承認状態・成功履歴を更新しない。公開URLと通常文は保存・更新・依頼できる。
- 修正前の基準は `d32c0246e3ee6b5c93a2ff053dcc78b9ee4af21f`。中継5経路は期待422に対して200、MCPの作成・更新・承認依頼は期待した道具エラーに対して成功となり、8 failed / 91 passed（終了コード1）で再現した。修正後は同じ回帰試験に加え、公開URL・通常文・MCP応答形式・既存吹き出し・共通HTTP境界・送信直前のbuild/parse防御を含む5ファイル161件が成功（終了コード0）。
