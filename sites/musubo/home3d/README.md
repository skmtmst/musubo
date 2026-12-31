# トップページの3D（home3d）

`public/assets/home3d/home3d.js` の元になるソースです。配布物（dist）には入りません。

- `entry.js`：入口。見出しを1文字ずつに分け、動きを減らす設定の端末では3Dを止めます。ニュースの窓もここで開きます
- `app.js`：3Dの場面と、スクロールの場所ごとの動き（three.js 0.160.0）
- `copy.js`：案内の文が見えている範囲。どの止まる所でも文が薄くならないように、範囲の端から離して置きます
- `plain.js`：3Dをやめて、文を上から並べる表示へ切りかえます。動きを減らす設定・3Dが使えない端末・途中で3Dが止まった時に使います
- `ink.js`：線と面を、手で描いた絵のように見せる仕上げ
- `buddy.js`：むすぼん。管理画面の案内役（`apps/web/src/v8/musubot/character`）と同じ絵を使います
- `acts.js`・`team.js`：場面ごとの演技と、仲間の3人
- `signs.js`：業種と、できることの看板。看板の画面は `public/assets/home3d/` の画像です

止まる所（21か所）とメニューは `public/assets/nav.js`、業種・できることの名前と行き先は `src/content.mjs` にあります。止まる所を変えたら両方を直します。ずれると `test/nav.test.mjs` が不合格になります。

看板の画像は、架空の店と名前だけを入れた画面です。差し替える時も、実在の人の名前・メールアドレス・店の情報が写った画像を入れないでください。

奥行きを読む所は `highp` を指定しています。外すと、一部のスマートフォンで絵に縞が出ます。

## 作り直し方

サイトの配信制限（CSP）は `script-src 'self'`・`connect-src 'none'` です。外の配信元や fetch は使えないので、three.js とむすぼんの絵を1本のファイルにまとめます。

```
cd sites/musubo/home3d
npm install --no-save esbuild three@0.160.0
npx esbuild entry.js --bundle --format=esm --minify --target=es2020 --legal-comments=none --outfile=../public/assets/home3d/home3d.js
sed -i 's/[ \t]*$//' ../public/assets/home3d/home3d.js   # 行末の空白が残ると、PRの検査（git diff --check）が不合格になる
```

three.js は MIT ライセンスです（Copyright © 2010-2024 three.js authors）。
