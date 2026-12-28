> 文書：booking-passes の動き（BEHAVIOR.md）｜区分：今の説明｜最終確認：2026-12-29（日本時間）

# 回数券・月謝と店舗用iPadの回数券利用の動き（BEHAVIOR.md）

対象：[現役の入口・本体](README.md)。管理画面のプラン一覧（`passes-tab.tsx`）・作成編集（`create.tsx`・`disclosure-dialog.tsx`）と、店舗用iPad・過去の飲食店舗での回数券利用（`store-device-passes.tsx`）。

## 入口と受け付ける URL

- `/booking/menus?tab=passes` → `passes-tab.tsx`（予約設定の「回数券・月謝」タブ。飲食スタイルでは左メニュー「予約・来店」の「回数券・月謝」からも直接開く）
- `/booking/passes/new`（下書きの編集は `?id=<planId>`） → `create.tsx`（回数券・月謝を作る／下書きを直す）
- `/restaurant-test/reservations/passes` → `store-device-passes.tsx`（店舗用iPadメニュー「回数券」、予約の詳細ドロワーの［回数券を確認・使う］、または「店頭で回数券を使う」から開く。`?storeId=&reservationId=&friendId=&date=&q=` で対象のお客さまを引き当てる）

## A. 店舗用iPad・店頭での回数券利用（store-device-passes.tsx）

- 左欄で本日の予約客を選ぶか、お名前・電話番号で検索してお客さまを特定すると、`GET /api/restaurant-test/reservations/customer-passes?account_id=&storeId=&friendId=` でその店舗の店頭用回数券を読み込む。
- 読み込み失敗時は赤の知らせと［もう一度読み込む］を出し、「持っている回数券はありません」と混同させない。店舗やお客さまを切り替えた瞬間から前の人の券や使用記録を表示せず、遅れて届いた古い応答も捨てる。
- 保有券は「使える回数券」（`unusableReason === null`）と「使えない回数券」（`used_up` 使い切り／`expired` 期限切れ／`not_started` 利用開始前／`billing_stopped` 支払い確認中／`revoked` 失効済み）に分けて理由を出す。1画面の緑の主ボタンは最大1つにする。
- ［1回使う］を押すと確認の窓を開き、お客さま名・券名・使用前後の残り回数（`残り N 回 → 使用後 N-1 回`）・有効期限と、「有効期限を過ぎたあとは、使用の取り消しができません。」の注意1行を出す。確定すると `POST .../customer-passes/:id/use` を送る。
- 「使用した記録」には未取消の使用（`uses`）を新しい順に並べ、各行の `use.id` を使って［取り消す］確認の窓から `POST .../customer-passes/:id/operations/:operationId/reverse` を送る。有効期限切れ・失効済みの券の使用記録は押せない理由を添えて止める。
- `Idempotency-Key` は1回の操作（確認の窓を開くたび）に1つ発行する。送信中の連打は同期ロックで止め、二重に送信しない。
  - 通信失敗・5xx・タイムアウト時は同じ `Idempotency-Key` を保持したまま［もう一度］で再送できるようにする。
  - 通信途中に画面全体を読み直した場合は、保存した中断印から先に `customerPasses` を読み直して「使用した記録」に反映されているか確かめる案内を出し、勝手に新しいキーで自動送信しない。
- `409` の3種類を店の人に分かる言葉と次の行動（［一覧を読み直す］）に分けて案内する。
  - `store_pass_unavailable`：残り0回・期限切れ・失効・取消済みのため使えない／取り消せない旨と、一覧の読み直しを案内する。
  - `store_pass_restore_limit`：取り消すと購入時の元の枚数を超えるため取り消せない旨と、回数調整は管理画面の友だち詳細で行うよう案内する。
  - `idempotency_conflict`：同じ操作番号が別の操作で使われたため送信を止めた旨と、一覧を読み直して残り回数・使用記録を確認してからやり直すよう案内する。
- 店舗端末（`store.device`）では既存の担当者選択（`ensureStoreDeviceOperator` / `X-Store-Device-Operator-Id`）を通す。飲食店から別スタイルへ変更した店でも、過去の予約・保有券がある場合は `/restaurant-test/reservations/passes` を `StyleGate`（`pastRestaurantReadable`）経由で開いて利用できる。閲覧のみ・編集権限なしの担当者には `lockedReason` を付けて操作を止める。

## B. 管理画面のプラン作成・一覧（create.tsx・disclosure-dialog.tsx・passes-tab.tsx）

- 手順1（種類と値段）：回数券か月謝、名前、値段、回数を入力する。月謝に切り替えたときは対象を予約メニューへ戻し、店頭のお会計とLINEで売る印を外す。
- 手順2（使える場所・予約）：対象を「予約メニュー」と「店頭のお会計（飲食店）」（`targetKind: 'store_checkout'`、回数券のみ）から選ぶ。店頭のお会計を選んだときは店舗（`storeId`）を必須で選び、予約メニューは空（`menuIds: []`）にする。
- 手順3（期限と利用ルール）：期限欄のすぐそばに「店頭・LINE販売は上限180日（6か月）」を出す。店頭のお会計またはLINEで売る印がオンの回数券は選択肢と検証を180日以内に絞る。
- 手順4（LINE で売る）：オンライン決済の接続前のため、今はまだお客さまがLINEの画面から購入できないことを明示し、今すぐ買えるように読める文言は出さない。
  - `GET/PUT /api/booking/admin/pass-sales-disclosure` で特定商取引法に基づく表記（販売事業者名・運営統括責任者・所在地・電話番号・メールアドレス・利用条件と返金特約の6項目、版競合409時は最新を読み直す）を保存する。
  - 表記が未保存の間（または月謝・読込中・読込失敗の間）は「LINE で売る印」（`lineSalesEnabled`）を押せない状態にし、「LINEで売るには、先に特定商取引法に基づく事業者の表記を保存してください。」を押せない理由としてスイッチと欄のそばに出す。
- 各手順の［次へ］は副ボタンにし、画面全体で緑の主ボタン（フッターの［作る］、または開いている窓の確定ボタン）が常に1つだけになるようにする。
- 一覧（`passes-tab.tsx`）では、店頭のお会計プランに「店頭のお会計（店舗名）」、LINE販売対象プランに「LINEで売る印あり（購入は未公開）」を表示し、複製時も店頭区分・店舗・LINE販売印を引き継ぐ。店頭のお会計プランがある場合は［店頭で回数券を使う］から利用画面へ移動できる。
