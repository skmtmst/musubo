> 文書：友だち追加URLの一覧（V8）の動き｜区分：今の説明｜最終確認：2027-01-01（日本時間）

# 友だち追加URLの一覧（V8）の動き

入口：`app/inflow-links/page.tsx`（`?tab` なし／`?tab=links` は `src/v8/inflow-links/list.tsx`。全経路をV8に固定）。
絵：一覧 `xbHxg`・1152 `y1ztx`・閲覧のみ `EMUl9`・QR コードの小窓 `GtI4Y`。

## 受け付ける URL と指定
- `/inflow-links`・`/inflow-links?tab=links`：この一覧。
- `?tab=script`・`?tab=ads`・`?tab=connections`（`&view=history`）：この一覧は出ない。★V8 ではタブを出さない（絵 XjOte・qSTVR にタブが無い。戻るは見出しの「友だち追加URLへ」）。`script` は `site-script.tsx`、`ads` は `ads.tsx`、`connections` は今の [現役の入口・本体](README.md)。
- 一覧そのものは URL の指定を読まない（今の一覧と同じ）。

## 呼ぶ口（今の一覧と同じ）
- 行：`GET /api/entry-routes?account_id=`・`api.entryRouteGenres.list()`・`GET /api/analytics/ref-summary?lineAccountId=`・`api.trackedLinks.list()`
- 補助（行を待たせない）：`api.pools.list`（multi_store_hierarchy が有効のときだけ）・`api.pools.listAccounts`・`api.scenarios.list`・`api.templates.list`（未登録の流入を登録する窓の候補。行に出す名前は経路の `introTemplateName`）・`api.tags.list`（切られている機能は呼ばない）
- 数の帯の4枚目：`api.adPlatforms.list(accountId)`（有効なものの数と名前）。アカウントを替えた時だけ空に戻して読み直す。一覧の読み直しでは消さず、前のアカウントの遅い返事は捨てる
- 役割：`本人情報の共通読取（useStaffRole / loadStaffIdentity）`（`useStaffRole`）。owner／admin 以外は閲覧のみ。ただし「流入」（`/inflow-links`）を任された staff は、経路の作る・編集・止める／再開ができる（口の `requireEntryRouteManagement` と同じ。監査 WEB034）。フォルダの追加・名前の変更・完全削除は owner／admin だけ
- 受付の停止・再開（行の「…」）・まとめて操作：`api.entryRoutes.update(id, { isActive })`／`{ genre }`。どれも読んだ時の版（`expectedUpdatedAt`）を添える。ほかの人が先に変えていたら、止める確認は窓の中の帯、再開は知らせの［最新を読み込む］、まとめて操作は結果の行で伝え、上書きしない
- 未登録 ref の登録：`register-route-dialog.tsx`（`api.entryRoutes.create`）。登録ずみの経路を変える「編集する」は詳細（`/inflow-links/detail?id=`）へ移る。編集の窓は無い
- URL の表示・コピー・QR は末尾（`urlSlug`。無ければ `refCode`）で作る。検索は名前・識別子・末尾を見る
- フォルダの追加・名前の変更：`api.entryRouteGenres.create(name)`／`update(id, name)`
- QR：`/api/qr?size=320x320&data=<URL>`（PNG）・`api.entryRoutes.qrPdf(id)`（印刷用 PDF）
- 保存先（localStorage）は使わない

## 行の作り方（今の一覧と同じ判断。`rows.ts`）
- entry_routes → tracked_links（有効・集計に出るものだけ）→ 集計だけにある ref（未登録）の順に1行へ
- 停止中の entry_route と有効な tracked_link が同じ ref にあれば tracked_link を出す
- アカウントを選んでいるときは、友だち追加がある／Pool 未設定の登録済み／そのアカウントに配るプールの行だけ
- 数の帯・フォルダの件数は、フォルダ・検索・絞り込みの前で数える
- 登録済みで有効・計測記録のない経路は「受付中」と表示し、「計測済」と区別する。集計取得に失敗した場合も受付状態は表示するが、記録なしとは断定しない。

## 今の一覧と違うところ（見せ方だけ）
- タブを出さない。ほかのページへは見出しの「広告とのつなぎ」「サイトスクリプト」から「広告とのつなぎ」を開き、数の帯「広告とつないだ」の文字リンク「広告連携を開く」から広告連携へ行く
- 数の帯「動きが未設定」の「未設定を見る」から、その経路だけに絞れる。集計を取得できていない時と0件の時は絞る操作を出さない（L4・差し戻しJ）
- 「まとめて操作」は表の下の一括バー（止める・再開する・フォルダへ移す）から開く。窓は押した操作を選んだ状態で開く
- 行の右は「コピー」「…」（「編集する」は「…」の中。未登録 ref は「登録する」、クリック計測だけの行は「—」）。QR は「…」の「QRコードを見る」から
- 最新追加は「9/30 14:12」の形（今の一覧は日付だけ）
- 閲覧のみの人には、作る・フォルダを追加・チェック・編集・登録する・「…」の変える操作を置かずに隠す（2026-10-06 オーナー決定）。「…」は QRコードを見る・URLをコピーだけ残す。作るボタンの場所だけ空けてフォルダの列の並びを保つ
- フォルダの名前の変更は、選んだフォルダの行の「…」から
- QR の小窓は、題「〇〇 の QR コード」→ QR → URL とコピー → 注 → 「印刷用 PDF」「PNG を保存」（停止中も QR・コピー・ダウンロードを残し「停止中」と出す）

## 共通の行と「届くもの」
- いちばん上に「共通（どこから追加しても）」を1行出す。消せず、フォルダに入らず、まとめて選べない。検索・絞り込み・件数には数えない。開くと `/inflow-links/common`
- 「届くもの」は、共通・決まりの後に入口のタグ・メッセージ・シナリオ・クーポンを並べる。決まりを読めない時は共通の中身を言い切らない。決まりの読み方は [友だち追加URLの決まり](../friend-add/BEHAVIOR.md)

# 友だち追加URLの詳細（V8・detail.tsx・板 Q5le3）

入口：`app/inflow-links/detail/page.tsx`（`src/v8/inflow-links/detail.tsx` に固定）。`/inflow-links/edit?id=` はここへ移すだけ。
見るのも変えるのもこの1枚。上から 題と札と「…」→ 数の帯 → 左に設定・右に配る物 → 来た友だち・月別の内訳・注文。

## 受け付ける URL
- `/inflow-links/detail?id=<経路ID>`。`id` が無ければ `?ref=`（`refCode` か今の末尾）を一覧から引いて決める。どちらも無ければ「見る流入経路が指定されていません」。404 は「見つかりません」、それ以外の失敗は「読み込めませんでした」＋もう一度。
- 下のカード：`records`（`friends`・`months`・`orders`）、`friendSearch`・`friendChip`・`friendPeriod`・`friendPage`・`friendPageSize`。前の画面の `friendChip=month` は期間「今月」として読む。

## 呼ぶ口（`use-route-detail.ts`）
- 経路：`api.entryRoutes.get(id)`。補助：`list()`（別リンクの候補）・`api.entryRouteGenres.list()`（フォルダ）
- 数：`api.entryRoutes.funnel(id)`。友だち：`GET /api/analytics/ref/:refCode`。注文の合計：`api.entryRoutes.orderSummary(refCode)`、明細は `ref-orders.tsx`
- 選ぶ欄の候補は経路のアカウントの物だけ（`api.tags.list`・`api.scenarios.list`・`api.templates.list`）。`api.pools.list` は multi_store_hierarchy が有効のときだけ
- 「最初のメッセージ」の候補は、公開ずみで質問でないテンプレートだけ。選んでいる物が候補に無い時は `introTemplateName` の名前で出し、選んだまま残す。保存先も同じ条件で断り、`introTemplateId` の欄に理由を出す
- それぞれ別に読み、失敗した所だけ「—」と読み直しを出す。0 とは出さない。別の経路へ移ったあとに届いた答えは捨てる

## 設定（`detail-form.tsx`）
- 基本（名前・フォルダ・URLの末尾・LINEアカウント・追加先グループ）／この入口から来た人に届くもの（タグ・メッセージ・シナリオ・共通のあいさつとシナリオも届けるか・届く順の文・詳しい決まり）／クーポン。LINEアカウントは変えられない。追加先はグループがあるときだけ出す
- 渡すクーポンの欄（作る・編集・登録の窓で共通）は、公開中で使える期間内のこの店のクーポンだけを候補にする。読み込み中・読み込めない（［クーポンをもう一度読み込む］）・候補が0件を分けて出す。選んでいたクーポンが選べなくなった時は空に見せず、その名前と「停止中です」「公開されていません」「使える期間が終わっています」「まだ使える期間の前です」を赤い欄で出し、選んでいた値は消さない
- 詳しい決まりは入口の設定と別に保存する。決まりを保存した後で入口の保存だけ失敗した時は、残った方を伝えて入力を残し、入口の保存だけをやり直せる
- 入口の設定の保存は1回で全部（`api.entryRoutes.update`）。`urlSlug` は変えた時だけ送り、開いた版を `expectedUpdatedAt` で添える
- 末尾は半角の英数字・`-`・`_`。書いている間に `slugAvailability` で確かめ、使用中なら欄に「この末尾はほかで使われています」。空いたと分かれば消す。確かめられなくても保存は止めず、最後は保存の `slug_taken` で判定する
- 失敗したら入力を残し、理由を欄か保存の上に出す。ほかの人が先に保存していたら（`VERSION_CONFLICT`）比べる・読み込むの帯を出し、読み込むまで保存できない
- 「…」で受付だけを変えた時は、書きかけを残したまま新しい版を使う。その応答に設定の違いが混ざっていたら古い版のままにして、保存で競合にする。書きかけが無ければ、違いも欄へそのまま出す
- 何も届かない設定は「それでも保存する」を押すまで保存しない
- 書きかけのまま離れる時（［キャンセル］・メニュー・友だちの行）は未保存の確認を出す

## 配る物（`detail-share.tsx`・`qr-dialog.tsx`）
- URL・QR は保存ずみの末尾で作る。書きかけの末尾は使わない。前の末尾と `refCode` の URL もサーバーが受け続ける
- 停止中は QR を出さず、［QRを保存］［ポスターを作る］は押せない。理由はボタンの下に1行で出す。URL のコピーは残す

## 友だち募集のポスター（`poster-dialog.tsx`・`poster-design.ts`・`poster-draw.ts`・`poster-pdf.ts`）
- 開く所は詳細の「お客さまに配る」と、一覧の QR の窓。QR の窓から開いた時は、閉じると QR の窓へ戻る
- 選ぶ物はデザイン4つ・キャッチコピー（見本4つ、または自分で24文字まで。空なら載せない）・紙（A4・A5・はがき）・言葉（日・英・中（繁体字）・韓）。クーポン付きの URL の時だけ、クーポンの見本を足す
- 言葉を変えると、見本を選んでいた時は同じ順番の見本へ移る。自分で書いた文は変えない
- QR は保存ずみの末尾の URL で作り、白地・4ますの余白・1ますを整数の画素で描く。デザインで色を変えない
- 載せる店の名前は経路の LINE アカウント名。窓の中で経路を替えたら、替えた先の名前にする。分からない時は載せない。長い名前と文は紙に収まるまで小さくする。LINE のロゴとキャラクターは使わない
- 見本・画像・PDF は同じ描き方で、ブラウザの中だけで作る。画像は 300dpi の PNG、PDF は紙の実寸の1ページ。サーバーには何も残さないので、閉じる時の確認は出さず、閲覧のみの人も使える
- QR を作れない時は保存を止めて「もう一度」を出す。保存に失敗した時は選んだ内容を残して知らせる

## 受付の操作（「…」・`detail-route-dialog.tsx`）
- 止める・再開・送る・送るのをやめるは、読んだ時の版（`expectedUpdatedAt`）を添える。ほかの人が先に変えていたら（`VERSION_CONFLICT`）「ほかの人が先に…保存しました」と［最新を読み込んで続ける］を出し、読み込むまで進めない（`use-route-conflict.tsx`）。削除は版を受けないので、名前の入力で確かめる
- 応答を待つ間に別の画面・経路へ移ったら、知らせも窓も持ち越さない
- 止める：`{ isActive: false }`／別リンクへ送る：`{ redirectUrl }`（転送先は必ず選ばせる。末尾が変わっても切れないよう `refCode` の URL を送る）／削除：`DELETE /api/entry-routes/:id`（名前の入力が一致したときだけ）／再開：`{ isActive: true }`
- 別リンクへ送る時は、受付を止めている経路と、たどると送り元（または一度通った経路）へ戻る経路を選べない（`redirect-target.ts`）。ほかの人の変更で輪になるなどしてサーバーが断った時は、その理由を窓に出す
- クーポンを渡す経路はサーバーが転送しないので、「別リンクへ送る」を選べない
- 止めた・送った後は詳細に残り、札で結果が分かる。削除の後だけ一覧へ移る
- 完全削除は owner／admin だけ。「流入」を任された staff の「…」には出さない

## 別リンクへ送っている時（`detail-redirect.tsx`・`redirect-target.ts`）
- `redirectUrl` がある経路は、数の帯の上に「別リンクへ送っています（送り先の名前）」と［送るのをやめる］を出す。「…」は「送り先を変更する」になる。経路の一覧を読み終わるまでは出さない
- 送り先の名前は、元の末尾と今の末尾のどちらで保存されていても引く。引けない時は「送り先の名前を確認できません」。友だち追加URLではないページは、そのURLを出す
- 受付を止めている・クーポンを渡す経路は送られないので「送る設定があります」と理由を出す。送り先が受付を止めている時は「いまは友だち追加できません」と知らせる
- 解除は `{ redirectUrl: null }`。確かめの窓で、お客さまがどこへ進むようになるかを1文で伝える。失敗したら窓に理由を残す。閲覧のみは灰色と理由

## 数と一覧
- 帯：クリック・友だち追加（追加率・今月）・いま残っている（ブロック）・成果（フォーム）・購入（金額・返金）。クーポン付きは 読み取り・友だち追加・受け取った・使った
- 月の区切りは日本時間
- 誰も来ていない（友だち0・追加0・注文0 がどれも読めた）時だけ「まだ友だちはいません」のカードにする。1つでも読めなければタブを残す
- 閲覧のみの人には中身を見せ、欄・保存・「…」は灰色と理由。コピーと QR の保存は使える

# サイトスクリプト（V8・site-script.tsx・板 XjOte）

入口：`app/inflow-links/page.tsx` の `?tab=script`（V8専用で）。写し元：[現役の入口・本体](README.md)（import はしない）。

## 呼ぶ口（今と同じ）
- `api.siteTracking.pages`・`api.siteTracking.summary`・`api.measurementSites.list`（アカウントで絞る）、鍵は `api.siteTracking.trackingKey`（取れないときはコードを出さない）
- サイトの追加・直し：`api.measurementSites.create`／`update`、止める（理由必須）：`stop`、再開：`resume`
- 役割：`本人情報の共通読取（useStaffRole / loadStaffIdentity）`（owner／admin だけ変えられる）

## 今と違うところ（見せ方だけ）
- 成果を数えるサイトの表は板いっぱい。列は サイト・ドメイン・状態・最後に届いた（10/1 21:14）・「…」
- 行の「…」を押すと、表の下の操作の行がそのサイトの「編集・止める・再開する」になる（選んでいないとき・当てはまらない操作は押せない形）
- 「貼りかたが分からないときは」は窓で開く（今は右の列のいちばん下の段）
- 閲覧のみには、サイトを追加する・「…」・操作の行を出さない

# 広告連携（V8・ads.tsx・板 qSTVR・広告費を手で入れる ZxKL5）

入口：`app/inflow-links/page.tsx` の `?tab=ads`（V8専用で）。写し元：[現役の入口・本体](README.md) の `AdMetricsV8`（import はしない）。

## 呼ぶ口
- `api.adPlatforms.list(accountId)`・`api.adCosts.list({ accountId })`・`api.entryRoutes.list(accountId)`・`本人情報の共通読取（useStaffRole / loadStaffIdentity）`
- 費用を手で入れる：`api.adCosts.create`（同じ流入元・同じ日は上書き）／取り消す（理由必須）：`api.adCosts.cancel`
- 広告の状態を再読み込み：`api.adPlatforms.importCost(id)`
- つなぐ：`ad-connection-dialog.tsx`（[現役の入口・本体](README.md) の写し。`api.adPlatforms.create`／`update`）

## 今と違うところ
- 送信履歴の口（`/api/ad-platforms/logs`）はこの画面に出す所が無いので呼ばない（失敗の判定は媒体の口だけ）
- 成果1件あたりは `/api/ad-costs` の `conversionCost` を出す（今は「—」固定）
- 未接続の媒体に「つなぐ」を出す（既存の接続の窓）
- 手で入れた費用は行の「…」で選び、下の操作の行の「取り消す」から窓を開く（今は行の「…」のメニュー）
- 手で入れた費用の4列目は「記録 9/15」（記録した日）。絵は入れた人の名前だが、口が返さない
- 閲覧のみには、費用を手で入れる・つなぐ・再読み込み・「…」・操作の行を出さない

# 広告とのつなぎ（V8・ad-connections.tsx・板 FDBsG）
入口：`/inflow-links?tab=connections`（page.tsx の V8 の枝）。2026-10-07 src/v8 に一から書いた（今までの V8 は [現役の入口・本体](README.md) の `AdConnectionsV8`）。

## 呼ぶ口
- 数の帯：`GET /api/ad-platforms/logs`（`summary` の 過去30日 送った・待っている・断られた。今と同じ）。やり直して成功の数は口が無いので「—」。
- 対応表（F-21）：`GET /api/ad-platforms/mappings?account_id=`。口は成果地点ごとに Google・Meta の2行を返すので、画面で1行にまとめる。
- 結びつける（F-21）：`PUT /api/ad-platforms/mappings/:pointId`（`account_id`・`provider`・`mode`・`expectedVersion`）。版が合わないと 409（ほかの担当者が先に更新）→ 赤い一言を出して読み直す。

## 動き
- 名前の欄：返している（結びつけないでなく名前がある）ときは名前。結びつけないで、口が自動の名前を出せるとき（owner・admin だけ）は選ぶ欄（結びつけない／自動で返す（名前））。それ以外は「—」。
- 状態：どちらかの媒体へ返していれば「返している」、どちらも返していなければ「返していない」。
- 閲覧のみ（owner・admin 以外）：選ぶ欄を置かない。閲覧のみの帯を出す。
- 足りない口：手で名前を入れる（`mode: manual`）・Google の変換アクション ID・返している対応を外す操作はこの画面に置いていない（口はあるが絵に場所が無い）。

# 広告への送信履歴（V8・ad-history.tsx・板 p0kA3）
入口：`/inflow-links?tab=connections&view=history`。2026-10-07 src/v8 に一から書いた（今までの V8 は `AdHistoryV8`）。

## 呼ぶ口
- 一覧：`GET /api/ad-platforms/logs`（`page`・`limit=20`・`status`・`query`。今と同じ）。媒体：`GET /api/ad-platforms`。
- やり直す（F-22）：`POST /api/ad-platforms/logs/:id/retry`（owner だけ）。送れたら知らせ、また断られたら赤い一言。終わったら読み直す。
- CSV で書き出す：今と同じ列（日時・成果・クリックの種類・状態）を、いま見えている行だけ。

## 今と違うところ
- 状態の言い方は絵どおり（待っている・送れた・断られた・送っていない）。
- 媒体の絞り込みは口に無いので、読めたページの中で絞る。件数は「全体 件中 見えている 件」。
- 流入元・次の予定は口が返さないので「—」（待っているものは「送信待ち」）。断られた理由は札の title と、下の注（そのページで最初の断られた理由）に出す。
- 行を開いて理由を見る段（「理由を閉じる」）はやめた。

- WEB-034（2026-10-09 オーナー決定）：流入経路の編集権限を持つ運用スタッフにも、作成・編集を出す。フォルダ管理の権限は別に判断する。

- 保存時の入力不足（Lark c615fc48・案A）：入力不足だけでは保存ボタンを無効にしない。共通 Button の `missingInput` で、押した後に「保存できません。〜」を表示し、既存の欄チェックで赤枠と最初の不足欄への移動を行う。入力を直すと赤枠と不足の表示を消す。権限・保存中・読み込み失敗・競合の制限と、自動保存の条件は維持する。
