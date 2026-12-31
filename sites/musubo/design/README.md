# デザインの元

## 書体（M PLUS 1、SIL OFL 1.1）

`public/assets/fonts/mplus1.woff2` は、サイトで使う文字だけを入れた軽い版です。1つのファイルで、細い字から太い字まで出せます。文を変えて試験「サイトの文字が、配っている書体に全部入っている」が不合格になったら、足りない文字を `font-chars.dat` に足して、作り直します。使用許諾は `public/assets/fonts/OFL-mplus1.txt` にあります。

```
pip install fonttools brotli
# 元の書体：https://github.com/google/fonts/tree/main/ofl/mplus1
python3 -m fontTools.subset 'MPLUS1[wght].ttf' --text-file=design/font-chars.dat --flavor=woff2 --layout-features=kern,palt,liga --output-file=public/assets/fonts/mplus1.woff2
```

矢印（←→↓）は元の書体に無いので、端末の書体で出ます。

## 共有画像の書体（Shippori Mincho B1、SIL OFL 1.1）

`og.html`（リンクを送った時に出る画像の元）は、`public/assets/fonts/` の Bold・ExtraBold を使います。
