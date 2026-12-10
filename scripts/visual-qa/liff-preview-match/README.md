# お客さまのデザインの予約見本の照合

設定の予約タブは `apps/liff/preview` の隔離文書を読み、公開予約の実部品とCSSを使う。サロン/飲食はWorkerの共用入口、面談はLIFFアプリの `/booking`、イベントは配備用イベント入口。認証・実データを持たず、全API応答はメモリ内。LINE SDKはこの束だけ無操作に置換し、通信・フォーム送信をCSPでも拒否する。

予約見本は `sandbox="allow-scripts"` のみ。親はoriginがnull、送信元が現在のiframeであることを確認し、表示の設定だけをpostMessageで渡す。公開された見本用CSS/JSには専用パスのCORS `*` が必要だが、認証付き要求は許可しない。通常の管理画面/APIへのCORS許可は追加しない。

- `reference.tsx` は見本の起動処理を使わず、公開側の入口から独立して描く。応答の架空データだけ共用する。
- `measure.js` は段の順番/DOM数、位置と寸法、色、角丸、書体・文字サイズ、余白を実CSSから読む。
- `check.ego.js` は配備用ヘッダーとsandboxを使う見本と、独立した公開部品の入口を390pxで比べ、4種類16段を撮影する。残り時間の秒数だけ正規化する。
- `serve-policy.mjs` は手元だけのサーバー。POSTは405で件数を数える。明示した `PREVIEW_QA_PROBE=1` の時だけ、固定の検査操作をする `sandbox-probe.js` をiframeへ挿入する。配備する見本にはprobeも任意コードを受け取る口も入れない。

## 手元での実行

Node22、依存の導入・共有パッケージbuild後に、共有build-lock経由で `pnpm --filter liff build:preview` と `pnpm --filter liff exec vite build --config vite.preview-qa.config.ts --outDir /tmp/preview-match-reference-assets` を実行する。見本の生成物はweb/public配下へ入り、webのpredev/prebuildでも自動生成される。生成物はGit管理しない。

空きポートを確認して、独立した入口のビルド済みファイルを4193で静的配信する。Vite devではCSSを読む順が本番と違うためビルド済みファイルを使う。リポジトリ直下で `PREVIEW_QA_PROBE=1 node scripts/visual-qa/liff-preview-match/serve-policy.mjs` を起動する（4194）。

ego-browserの同じTaskSpace内で `http://127.0.0.1:4194/__preview-policy` と `http://127.0.0.1:4193/?kind=salon` を開く。次の定数を `check.ego.js` の前へ付けて `ego-browser nodejs` に渡す。

```js
const SPACE_ID = 46;
const HOST_PAGE = 'p2', REFERENCE_PAGE = 'p3'; // 実際に得たラベル
const PREVIEW_PRESET = 'line'; // natural / modern / gentle / night も指定できる
const OUTPUT = '/絶対パス/撮影先';
const MEASURE_SOURCE = '/リポジトリの絶対パス/scripts/visual-qa/liff-preview-match/measure.js';
```

実ブラウザで親document/親fetch/Cookie/保存領域へのアクセス拒否、字体の読込、XHR遮断、書き込み0件を検査する。localhostの指定ポート以外では停止する。比較画像・measurements.json・isolation.jsonは作業のRESULTに結びつけ、検証環境の実店舗で撮れなかった段と混ぜない。

生成済み管理画面自体の確認は、mock APIを4192で起動し、そのURLをNEXT_PUBLIC_API_URLに指定したweb buildを使う。`PREVIEW_QA_ROOT=apps/web/out` を付けて同じサーバーを起動すれば、実際の設定画面も配備用ヘッダーで確認できる。Next devと同じ作業ツリーでNext buildを同時に動かさない。
