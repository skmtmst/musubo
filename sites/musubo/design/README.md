# デザインの元

## 明朝の書体（Shippori Mincho B1、SIL OFL 1.1）

`public/assets/fonts/` は、サイトで使う文字だけを入れた軽い版です。文を変えて試験「サイトの文字が、配っている明朝の書体に全部入っている」が不合格になったら、足りない文字を `font-chars.dat` に足して、作り直します。

```
pip install fonttools brotli
# 元の書体：https://github.com/google/fonts/tree/main/ofl/shipporiminchob1
python3 -m fontTools.subset ShipporiMinchoB1-Medium.ttf --text-file=design/font-chars.dat --flavor=woff2 --layout-features='*' --output-file=public/assets/fonts/Medium.woff2
```

Bold・ExtraBold も同じ手順です。
