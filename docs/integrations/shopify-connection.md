> 文書：Shopify のショッピングのつなぎ方と、Shopify 側に置く部品｜区分：今の説明｜最終確認：2026-12-31（日本時間）

# Shopify のショッピング

お店の Shopify の商品を、LINE の中の「ショッピング」で見せて売ります。商品・在庫・支払い・発送・返金は Shopify で行います。musubo は、カード情報と振込先の口座を受け取らず、残しません。

## 動きの流れ

1. お客さまがリッチメニューの「ショッピング」を開き、商品をカートに入れる
2. お届け先を入れ、送料まで入った合計を確かめる
3. 同じ LINE の画面のまま、Shopify のお支払いの画面へ移る
4. 払い終わると、Shopify からの合図で注文が分かり、トークに注文の内容が届く
5. 完了の画面の［LINEに戻る］を押すと、ショッピングの完了の画面に戻る

## つなぎ方

1. お店が Shopify に musubo のアプリを入れると、Shopify の管理画面の中に musubo の画面が出る（`GET /api/shopping/open?embedded=1`。出せる場所はそのお店の管理画面だけ）
2. ［musubo と連携する］を押すと、musubo の「設定 › 連携」が新しいタブで開く。つなぐお店とアカウントを確かめて［連携する］を押す
3. Shopify の許可の画面 → 利用料の承認 → 「設定 › 連携」に戻る

つながった後は、同じ画面に、連携したアカウントの名前・公開しているか・次にする事が出ます。ボタンを押すと、そのアカウントの Shopify の窓が開きます（アドレスにはアカウントの番号を出さず、照らし合わせる印だけを付けます）。画面は App Bridge の印（1分だけ使える署名）を付けて `GET /api/shopping/embedded` を読みます。日本語と英語があり、Shopify の管理画面の言葉に合わせます。つなぐボタンのリンクには、その画面で確かめたお店の証明（30分）を付けます。証明の無いお店にはつなげません。

アプリの設定で必ずそろえる物：「Embed app in Shopify admin」をオン、Scopes をアプリの版に登録、古いインストールの流れ（legacy install flow）はオフ。こうすると、入れた時・入れ直した時の許可を Shopify が先に済ませてから、musubo の画面が開きます。
Scopes は `apps/worker/src/features/shopping/config.ts` の `SHOPIFY_SCOPES` と同じ7つにします。足した時は、アプリの新しい版を出し、つないでいるお店でアプリを開いて許可し直します。`unauthenticated_` の3つは、合言葉を外せない試し用のお店の商品とカートを読むためです。本物のお店が自分で閉じた時は、LINE でも商品を出しません。

## 設定の名前

すべて Masato が登録します。そろうまで、「連携」に Shopify の行は出ません（`SHOPIFY_FEE_TEST` は、書かなければ試験の請求）。

| 名前 | 中身 |
|---|---|
| `SHOPIFY_CLIENT_ID`・`SHOPIFY_CLIENT_SECRET` | musubo の Shopify アプリの番号と鍵 |
| `SHOPIFY_INSTALL_URL` | お店がアプリを入れる画面の場所 |
| `SHOPIFY_FEE_PERCENT`・`SHOPIFY_FEE_CAP_JPY` | 利用料の率（%）と、30日ごとの上限（円） |
| `SHOPIFY_FEE_TEST` | `false` と書いた時だけ、本当の請求になる |

## Shopify 側に置く部品

`integrations/shopify/line-return` は、支払いの完了の画面に［LINEに戻る］を出す部品です。musubo の配備には入りません。Shopify のアプリの一部として、Shopify の道具（Shopify CLI）で別に出します。

- 行き先は、支払いへ進む時にカートへ付けた `_musubo_return` を読みます。`liff.line.me` のショッピング以外の行き先は使いません
- お店のサイトで買った注文には出しません
- お店は、Shopify の「チェックアウトとアカウント」の編集画面で、サンキューページにこの部品を置きます。Starter プランでは置けません
- 置いていないお店でも、注文の内容はトークに届きます

## まだ確かめていないこと

- 本物の Shopify での、つなぐ → 買う → 知らせ → 戻る の通し
- スマホの LINE の中で、支払いの画面が最後まで動くか（Shop Pay・Apple Pay を含む）
- 完了の画面から［LINEに戻る］を押した時に、同じ LINE の画面で開くか
