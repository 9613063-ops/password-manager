# パスワード生成

パスワードを作ってコピーするだけのアプリ。`docs/` を GitHub Pages から配信する。

- 端末の中だけで作り、保存も送信もしない（長さと文字種の設定だけを端末に覚える）。
- 保存と同期ができた前の版は、タグ `with-vault` にある。

テストは、`docs/` を localhost で配信して `node test/test.js http://localhost:8123/` を実行する（Playwright が必要）。
